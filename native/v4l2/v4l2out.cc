// The virtual webcam's picture: writes frames to a v4l2loopback device, which video-call apps then see as a camera.
//
//   list(): [{ path, name, driver, loopback }] — the video devices on this computer.
//   new Output(path, width, height, fpsN, fpsD): opens the device and sets it to YUYV at that size.
//   output.write(data, width, height, format, mirror?): scales the frame to fit (black bars), converts it and writes
//     it. format is 'UYVY', 'BGRA' or 'BGRX', rows packed. Returns false when the device didn't take it.
//   output.close()
//
// Webcams send YUYV, which every app reads; the device keeps one size, so every frame is scaled to it. Webcams'
// colours are BT.601 (call apps and browsers read them so), while NDI's HD pictures are BT.709: they're converted.

#include <napi.h>

#include <fcntl.h>
#include <linux/videodev2.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include <dirent.h>

#include <algorithm>
#include <cerrno>
#include <cstring>
#include <string>
#include <vector>

namespace {

std::string Cap(const __u8* s, size_t n) {
  size_t len = strnlen(reinterpret_cast<const char*>(s), n);
  return std::string(reinterpret_cast<const char*>(s), len);
}

Napi::Value List(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  std::vector<std::string> paths;
  if (DIR* d = opendir("/dev")) {
    while (dirent* e = readdir(d)) {
      if (strncmp(e->d_name, "video", 5) == 0) paths.push_back(std::string("/dev/") + e->d_name);
    }
    closedir(d);
  }
  std::sort(paths.begin(), paths.end(), [](const std::string& a, const std::string& b) {
    return a.size() != b.size() ? a.size() < b.size() : a < b;
  });
  auto arr = Napi::Array::New(env);
  uint32_t i = 0;
  for (const auto& p : paths) {
    int fd = open(p.c_str(), O_RDWR | O_NONBLOCK);
    if (fd < 0) fd = open(p.c_str(), O_RDONLY | O_NONBLOCK);
    if (fd < 0) continue;
    v4l2_capability cap{};
    if (ioctl(fd, VIDIOC_QUERYCAP, &cap) == 0) {
      auto o = Napi::Object::New(env);
      o.Set("path", p);
      o.Set("name", Cap(cap.card, sizeof(cap.card)));
      std::string driver = Cap(cap.driver, sizeof(cap.driver));
      o.Set("driver", driver);
      o.Set("loopback", driver.find("loopback") != std::string::npos);
      arr.Set(i++, o);
    }
    close(fd);
  }
  return arr;
}

class Output : public Napi::ObjectWrap<Output> {
 public:
  static Napi::Function Init(Napi::Env env) {
    return DefineClass(env, "Output", {
      InstanceMethod("write", &Output::Write),
      InstanceMethod("close", &Output::Close),
    });
  }

  explicit Output(const Napi::CallbackInfo& info) : Napi::ObjectWrap<Output>(info) {
    Napi::Env env = info.Env();
    if (info.Length() < 3 || !info[0].IsString()) {
      Napi::TypeError::New(env, "Output(path, width, height, fpsN?, fpsD?)").ThrowAsJavaScriptException();
      return;
    }
    std::string path = info[0].As<Napi::String>().Utf8Value();
    w_ = info[1].As<Napi::Number>().Int32Value() & ~1;
    h_ = info[2].As<Napi::Number>().Int32Value();
    int fpsN = info.Length() > 3 ? info[3].As<Napi::Number>().Int32Value() : 30;
    int fpsD = info.Length() > 4 ? info[4].As<Napi::Number>().Int32Value() : 1;
    if (w_ < 16 || h_ < 16 || w_ > 7680 || h_ > 4320) {
      Napi::RangeError::New(env, "Unsupported size").ThrowAsJavaScriptException();
      return;
    }
    fd_ = open(path.c_str(), O_RDWR);
    if (fd_ < 0) {
      Napi::Error::New(env, "Can't open " + path + ": " + strerror(errno)).ThrowAsJavaScriptException();
      return;
    }
    v4l2_format fmt{};
    fmt.type = V4L2_BUF_TYPE_VIDEO_OUTPUT;
    fmt.fmt.pix.width = w_;
    fmt.fmt.pix.height = h_;
    fmt.fmt.pix.pixelformat = V4L2_PIX_FMT_YUYV;
    fmt.fmt.pix.field = V4L2_FIELD_NONE;
    fmt.fmt.pix.bytesperline = w_ * 2;
    fmt.fmt.pix.sizeimage = w_ * h_ * 2;
    fmt.fmt.pix.colorspace = V4L2_COLORSPACE_SMPTE170M;
    if (ioctl(fd_, VIDIOC_S_FMT, &fmt) < 0) {
      std::string why = strerror(errno);
      close(fd_);
      fd_ = -1;
      Napi::Error::New(env, path + " is not a virtual camera that can be written to (" + why + ")").ThrowAsJavaScriptException();
      return;
    }
    // The driver may round the size.
    w_ = fmt.fmt.pix.width;
    h_ = fmt.fmt.pix.height;
    v4l2_streamparm parm{};
    parm.type = V4L2_BUF_TYPE_VIDEO_OUTPUT;
    parm.parm.output.timeperframe.numerator = fpsD;
    parm.parm.output.timeperframe.denominator = fpsN;
    ioctl(fd_, VIDIOC_S_PARM, &parm);  // optional: not every version takes it
    out_.assign(static_cast<size_t>(w_) * h_ * 2, 0);
    Blank();
  }
  ~Output() override { if (fd_ >= 0) close(fd_); }

 private:
  // Black: Y 16, U and V 128 (YUYV: Y0 U Y1 V).
  void Blank() {
    for (size_t i = 0; i < out_.size(); i += 4) { out_[i] = 16; out_[i + 1] = 128; out_[i + 2] = 16; out_[i + 3] = 128; }
  }

  // RGB to BT.601, studio range.
  static inline void Rgb(int r, int g, int b, int& y, int& u, int& v) {
    y = ((66 * r + 129 * g + 25 * b + 128) >> 8) + 16;
    u = ((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128;
    v = ((112 * r - 94 * g - 18 * b + 128) >> 8) + 128;
  }
  static inline uint8_t Clamp(int v) { return static_cast<uint8_t>(v < 0 ? 0 : v > 255 ? 255 : v); }
  // BT.709 YUV (from NDI) to BT.601, both studio range: luma takes a little of the colour, and the colour turns.
  static inline void From709(int& y0, int& y1, int& u, int& v) {
    const int cb = u - 128, cr = v - 128;
    const int dy = (102 * cb + 196 * cr) >> 10;
    y0 += dy;
    y1 += dy;
    u = ((1014 * cb - 113 * cr) >> 10) + 128;
    v = ((-74 * cb + 1007 * cr) >> 10) + 128;
  }

  Napi::Value Write(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (fd_ < 0) return Napi::Boolean::New(env, false);
    if (info.Length() < 4 || !(info[0].IsArrayBuffer() || info[0].IsTypedArray())) {
      Napi::TypeError::New(env, "write(data, width, height, format, mirror?)").ThrowAsJavaScriptException();
      return env.Undefined();
    }
    const uint8_t* src;
    size_t len;
    if (info[0].IsArrayBuffer()) {
      auto ab = info[0].As<Napi::ArrayBuffer>();
      src = static_cast<const uint8_t*>(ab.Data());
      len = ab.ByteLength();
    } else {
      auto ta = info[0].As<Napi::TypedArray>();
      src = static_cast<const uint8_t*>(ta.ArrayBuffer().Data()) + ta.ByteOffset();
      len = ta.ByteLength();
    }
    const int sw = info[1].As<Napi::Number>().Int32Value();
    const int sh = info[2].As<Napi::Number>().Int32Value();
    const std::string format = info[3].As<Napi::String>().Utf8Value();
    const bool mirror = info.Length() > 4 && info[4].ToBoolean();
    const bool uyvy = format == "UYVY";
    const int bpp = uyvy ? 2 : 4;
    if (sw < 2 || sh < 1 || len < static_cast<size_t>(sw) * sh * bpp) return Napi::Boolean::New(env, false);
    const bool bgr = format == "BGRA" || format == "BGRX";

    // Fit inside, keeping the shape; the rest is black.
    double scale = std::min(static_cast<double>(w_) / sw, static_cast<double>(h_) / sh);
    int dw = std::max(2, static_cast<int>(sw * scale)) & ~1;
    int dh = std::max(1, static_cast<int>(sh * scale));
    int ox = ((w_ - dw) / 2) & ~1;
    int oy = (h_ - dh) / 2;
    if (dw != lastW_ || dh != lastH_) { Blank(); lastW_ = dw; lastH_ = dh; }

    std::vector<int> xs(dw);
    for (int x = 0; x < dw; x++) {
      int sx = static_cast<int>((x + 0.5) * sw / dw);
      sx = std::min(sx, sw - 1);
      xs[x] = mirror ? sw - 1 - sx : sx;
    }
    for (int y = 0; y < dh; y++) {
      int sy = std::min(static_cast<int>((y + 0.5) * sh / dh), sh - 1);
      const uint8_t* row = src + static_cast<size_t>(sy) * sw * bpp;
      uint8_t* d = out_.data() + (static_cast<size_t>(oy + y) * w_ + ox) * 2;
      for (int x = 0; x < dw; x += 2) {
        int x0 = xs[x], x1 = xs[x + 1];
        int y0, y1, u, v;
        if (uyvy) {
          // UYVY: U Y0 V Y1 for each pair of pixels.
          const uint8_t* m0 = row + (x0 & ~1) * 2;
          y0 = row[x0 * 2 + 1];
          y1 = row[x1 * 2 + 1];
          u = m0[0];
          v = m0[2];
          From709(y0, y1, u, v);
        } else {
          const uint8_t* p0 = row + x0 * 4;
          const uint8_t* p1 = row + x1 * 4;
          int r0 = bgr ? p0[2] : p0[0], g0 = p0[1], b0 = bgr ? p0[0] : p0[2];
          int r1 = bgr ? p1[2] : p1[0], g1 = p1[1], b1 = bgr ? p1[0] : p1[2];
          int u0, v0, u1, v1;
          Rgb(r0, g0, b0, y0, u0, v0);
          Rgb(r1, g1, b1, y1, u1, v1);
          u = (u0 + u1) >> 1;
          v = (v0 + v1) >> 1;
        }
        d[0] = Clamp(y0);
        d[1] = Clamp(u);
        d[2] = Clamp(y1);
        d[3] = Clamp(v);
        d += 4;
      }
    }
    ssize_t n = ::write(fd_, out_.data(), out_.size());
    return Napi::Boolean::New(env, n == static_cast<ssize_t>(out_.size()));
  }

  Napi::Value Close(const Napi::CallbackInfo& info) {
    if (fd_ >= 0) { close(fd_); fd_ = -1; }
    return info.Env().Undefined();
  }

  int fd_ = -1;
  int w_ = 0, h_ = 0;
  int lastW_ = 0, lastH_ = 0;
  std::vector<uint8_t> out_;
};

Napi::Object InitModule(Napi::Env env, Napi::Object exports) {
  exports.Set("list", Napi::Function::New(env, List));
  exports.Set("Output", Output::Init(env));
  return exports;
}

}  // namespace

NODE_API_MODULE(ndi_tools_v4l2, InitModule)
