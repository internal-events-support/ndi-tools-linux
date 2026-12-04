# NDI Tools for Linux

NDI tools for Linux computers: Studio Monitor with a multiviewer, Screen Capture, Test Patterns, Webcam Input, Access Manager, Router, Bridge, a Discovery Server and NDI for VLC. It works like NDI Tools on Windows and macOS, which don't run on Linux. One app opens each tool in its own window, and several can run at once.

![The launcher, with all nine tools](docs/images/app.png)

**Download: [Linux AppImage](https://github.com/internal-events-support/ndi-tools-linux/releases/latest/download/NDI-Tools-for-Linux-x86_64.AppImage) · [Linux .deb](https://github.com/internal-events-support/ndi-tools-linux/releases/latest/download/NDI-Tools-for-Linux-amd64.deb)**

## Installing

You need 64-bit Linux, such as Ubuntu or Debian. The app carries the NDI library, so there's nothing else to install for NDI.

Install the .deb with `sudo apt install ./NDI-Tools-for-Linux-amd64.deb`, or use the AppImage. The AppImage needs FUSE: on Ubuntu 24.04 and later that's `sudo apt install libfuse2t64`. The .deb also puts the NDI plugin into VLC.

To remove the app use your package manager. Its settings are left in `~/.config/NDI Tools for Linux`, and NDI's own settings in `~/.ndi`.

### Updates

The app looks for updates when it starts and every six hours, but not while a tool is sending or showing something. It downloads them in the background and installs them when you quit. To install one sooner, press Update now in Settings → Updates.

It never updates by itself while it's running, or as it starts. You can turn automatic updates off in Settings → Updates.

## Studio Monitor

![A multiviewer of feeds from the observatory: Jupiter large, with Saturn, Mars, Earthrise, the telescope and a test card](docs/images/multiviewer.png)

Studio Monitor shows an NDI source with its sound, or a multiviewer of up to 16. Choose a source at the top. In the multiviewer, click a tile to hear it, double-click to see it alone, and right-click to choose its source. Double-click or F11 goes full screen. Open as many monitors as you like.

The buttons at the top record (with NDI's own recorder, to a .mov file), mute, choose what's shown over the picture, open the source's own settings page if it has one, and open the monitor's settings.

![Monitor settings, on the Video page](docs/images/monitor-settings.png)

| Page | Has |
|---|---|
| Video | Video delay, lowest latency, deinterlacing, low bandwidth, the alpha channel or a checkerboard behind it, flips, safe areas, a centre cross, the source's tally (a red or green border), connection reliability |
| Audio | Output, gain, audio delay (with the picture, or its own), meter scale and channels, which channels go to the left and right |
| Output | Full screen on a chosen screen, pixel for pixel, no window border, quarters of the screen, always on top, sending what it shows as an NDI source, and a second source over the picture (picture in picture, or by its alpha) |
| Recording | Where recordings go |
| Web control | Control every monitor from a browser on another computer or phone. While a monitor shows nothing, it shows the address and a QR code |

Web control is off until you turn it on, and anyone who can reach this computer can use it, so use it on a network you trust.

## Sending

**Screen Capture** sends a screen, a window or a camera as an NDI source, with this computer's sound or a microphone. On Wayland the desktop asks what to share.

![Test Patterns sending SMPTE bars with timecode](docs/images/test-patterns.png)

**Test Patterns** has all of NDI Test Patterns' patterns: 601 and 709 bars, colour fields and windows, IRE fields and steps, multibursts, zone plates, pixel and needle patterns, ramps and a crosshatch. It also has EBU and 100% bars, a checkerboard, a colour, a name slate and your own picture. Over the pattern it can show the source name, timecode, a frame counter, a moving box and a flash once a second. The sound is a 1 kHz tone, a left/right ident or a beep with the flash, at a chosen level. Each window is its own source.

**NDI for VLC** is a VLC plugin that sends what VLC plays as an NDI source. Its card on the launcher opens VLC sending to NDI. To send everything VLC plays, turn on Always send to NDI in its settings.

## Webcams

**Webcam Input** turns NDI sources into webcams and microphones for video-call apps and browsers: up to four, called NDI Webcam 1 to 4 and NDI Webcam Audio 1 to 4, one window each.

The cameras need `v4l2loopback`. Some kernels have it already; otherwise install it with `sudo apt install v4l2loopback-dkms`. With Secure Boot on, the install asks for a password, and the next restart asks for it again on a blue screen (Enroll MOK). Then press Set up the virtual cameras in Webcam Input. The microphones need `pactl` (`pulseaudio-utils`), which the .deb asks for.

## Router

![The Router's grid, sending Jupiter to the dome, Earthrise to the lobby and the telescope to the stream](docs/images/router.png)

The Router makes four NDI sources of its own, its outputs. Each can be switched to any of eight sources you choose, so whatever is watching it changes picture without anyone touching it. Choose the sources in the column on the left, then click where a source's row crosses an output's column to send that output there. NDI moves the receivers across itself, so nothing is re-encoded. Click an output's name for its picture, name and receivers. Keep the current routing as a preset to bring it back later in one click. The outputs exist while the Router window is open.

## Bridge

Bridge carries NDI sources between two copies of NDI Tools for Linux, over the internet or between networks that can't see each other. One side hosts and the other joins, with the same key. Each side chooses which of its sources to share, and the other side turns on the ones it wants: each arrives as an NDI source of its own, named after the computer it came from.

Pictures go as H.264 and sound as Opus, encrypted with the key. Only sources the other side has turned on are sent. What arrives is held back a little (half a second unless you change it) and played out at the sender's own pace, so an uneven line doesn't show. When the line is too slow, Bridge notices the delay growing, pauses pictures until it clears, and sends them at a rate the line can carry, while the sound carries on. If the other side goes quiet, Bridge says so, and after 20 seconds the joining side starts again by itself.

The hosting side needs a TCP port the other side can reach (5990 unless you change it). On a home or office network, forward it on the router to the hosting computer. Bridge only works with NDI Tools for Linux: NDI's own Bridge uses a protocol that isn't open.

## Network

**Access Manager** has NDI's settings for every app on this computer: the groups sources are sent and looked for in, discovery servers, other computers to look for sources on, how video comes in (Reliable UDP, multi-TCP, UDP or TCP), multicast and network adapters. Changes save as you make them, and NDI apps use them once they're restarted.

**Discovery Server** runs NDI's discovery server, for networks where sources aren't found on their own, such as other subnets or networks that block multicast. Point other computers at the address it shows, in Access Manager › Discovery.

## Activity

Settings → Activity lists what the app has done: sources found and lost, recordings, cameras and microphones made, and anything that went wrong.

## Development

Building from source, how it works and cutting a release are in [docs/development.md](docs/development.md).

NDI® is a registered trademark of Vizrt NDI AB. This app isn't made or endorsed by Vizrt.
