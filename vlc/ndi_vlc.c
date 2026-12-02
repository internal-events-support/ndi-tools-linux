/*
 * NDI for VLC: sends what VLC plays as an NDI source, picture and sound.
 *
 * One plugin with two modules, both called "ndi":
 *   - a video output ("vout display") that sends each picture as VLC shows it, at its time;
 *   - an audio output that sends the sound, each block at its time.
 * They share one NDI sender, so the source carries both. Choose them in VLC's Preferences (Video > Output and
 * Audio > Output module: "NDI"), or start VLC with  vlc --vout=ndi --aout=ndi  file.mp4
 * The source's name is set with --ndi-name (default "VLC"), its groups with --ndi-groups.
 *
 * The NDI library is loaded when the plugin is first used, from NDI_RUNTIME_DIR_V6, then from NDI Tools for Linux's
 * own copy (in /opt, or /usr/local/lib/ndi-tools-linux for the AppImage), then wherever the system finds libndi.so.6. Without it the modules decline and VLC uses another output.
 */
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>

#include <vlc_common.h>
#include <vlc_plugin.h>
#include <vlc_aout.h>
#include <vlc_picture_pool.h>
#include <vlc_vout_display.h>

#include "Processing.NDI.Lib.h"

#ifndef NDI_TOOLS_LIB
#define NDI_TOOLS_LIB "/opt/NDI Tools for Linux/resources/ndi/libndi.so.6"
#endif
/* Where the app puts libndi when it installs the plugin from its AppImage. */
#define NDI_TOOLS_SHARED_LIB "/usr/local/lib/ndi-tools-linux/libndi.so.6"

static int OpenVideo(vlc_object_t *);
static void CloseVideo(vlc_object_t *);
static int OpenAudio(vlc_object_t *);
static void CloseAudio(vlc_object_t *);

#define NAME_TEXT "NDI source name"
#define NAME_LONGTEXT "The name other NDI apps see this VLC as. They show it after the computer's name."
#define GROUPS_TEXT "NDI groups"
#define GROUPS_LONGTEXT "Groups the source is in, separated by commas. Empty: the groups set in Access Manager."

vlc_module_begin()
    set_shortname("NDI")
    set_description("NDI video output")
    set_category(CAT_VIDEO)
    set_subcategory(SUBCAT_VIDEO_VOUT)
    set_capability("vout display", 0)
    add_string("ndi-name", "VLC", NAME_TEXT, NAME_LONGTEXT, false)
    add_string("ndi-groups", "", GROUPS_TEXT, GROUPS_LONGTEXT, true)
    set_callbacks(OpenVideo, CloseVideo)
    add_shortcut("ndi")

    add_submodule()
    set_shortname("NDI")
    set_description("NDI audio output")
    set_category(CAT_AUDIO)
    set_subcategory(SUBCAT_AUDIO_AOUT)
    set_capability("audio output", 0)
    set_callbacks(OpenAudio, CloseAudio)
    add_shortcut("ndi")
vlc_module_end()

/* VLC looks for vlc_entry__<ABI>. Debian and Ubuntu's VLC calls its ABI 3_0_0ft64, others 3_0_0f; on 64-bit they are
 * the same, so the plugin answers to both. */
#ifdef VLC_T64
int vlc_entry__3_0_0f(vlc_set_cb, void *) __attribute__((alias("vlc_entry__3_0_0ft64"), visibility("default")));
#else
int vlc_entry__3_0_0ft64(vlc_set_cb, void *) __attribute__((alias("vlc_entry__3_0_0f"), visibility("default")));
#endif

/* ---- the NDI library and the shared sender ------------------------------------------------------------------- */

static vlc_mutex_t lock = VLC_STATIC_MUTEX;
static const NDIlib_v6 *ndi;
static NDIlib_send_instance_t sender;
static unsigned users;

static const NDIlib_v6 *LoadNdi(vlc_object_t *obj)
{
    char path[1024];
    const char *candidates[5];
    int n = 0;
    const char *dir = getenv(NDILIB_REDIST_FOLDER);
    if (dir && *dir) {
        snprintf(path, sizeof(path), "%s/%s", dir, NDILIB_LIBRARY_NAME);
        candidates[n++] = path;
    }
    candidates[n++] = NDI_TOOLS_LIB;
    candidates[n++] = NDI_TOOLS_SHARED_LIB;
    candidates[n++] = NDILIB_LIBRARY_NAME;
    candidates[n++] = "libndi.so";
    for (int i = 0; i < n; i++) {
        void *h = dlopen(candidates[i], RTLD_LOCAL | RTLD_NOW);
        if (!h) continue;
        const NDIlib_v6 *(*load)(void) = (const NDIlib_v6 *(*)(void))dlsym(h, "NDIlib_v6_load");
        const NDIlib_v6 *lib = load ? load() : NULL;
        if (lib && lib->initialize()) {
            msg_Dbg(obj, "NDI %s from %s", lib->version(), candidates[i]);
            return lib;
        }
        dlclose(h);
    }
    msg_Err(obj, "The NDI library was not found. Install NDI Tools for Linux, or set %s to the folder with %s.",
            NDILIB_REDIST_FOLDER, NDILIB_LIBRARY_NAME);
    return NULL;
}

/* The sender both modules use, made by the first to start. */
static NDIlib_send_instance_t Acquire(vlc_object_t *obj)
{
    vlc_mutex_lock(&lock);
    if (!ndi) ndi = LoadNdi(obj);
    if (ndi && !sender) {
        char *name = var_InheritString(obj, "ndi-name");
        char *groups = var_InheritString(obj, "ndi-groups");
        NDIlib_send_create_t c;
        memset(&c, 0, sizeof(c));
        c.p_ndi_name = (name && *name) ? name : "VLC";
        c.p_groups = (groups && *groups) ? groups : NULL;
        c.clock_video = false; /* VLC shows each picture at its time already */
        c.clock_audio = false;
        sender = ndi->send_create(&c);
        if (!sender) msg_Err(obj, "Could not make the NDI source \"%s\"", c.p_ndi_name);
        else msg_Info(obj, "Sending as NDI source \"%s\"", c.p_ndi_name);
        free(name);
        free(groups);
    }
    NDIlib_send_instance_t s = sender;
    if (s) users++;
    vlc_mutex_unlock(&lock);
    return s;
}

static void Release(void)
{
    vlc_mutex_lock(&lock);
    if (users && --users == 0 && sender) {
        ndi->send_destroy(sender);
        sender = NULL;
    }
    vlc_mutex_unlock(&lock);
}

/* ---- video ---------------------------------------------------------------------------------------------------- */

struct vout_display_sys_t {
    NDIlib_send_instance_t send;
    picture_pool_t *pool;
    NDIlib_FourCC_video_type_e fourcc;
    uint8_t *buf; /* planar pictures, packed the way NDI wants them */
    size_t size;
    int frame_n, frame_d;
    float aspect;
};

static picture_pool_t *Pool(vout_display_t *vd, unsigned count)
{
    vout_display_sys_t *sys = vd->sys;
    if (!sys->pool) sys->pool = picture_pool_NewFromFormat(&vd->fmt, count);
    return sys->pool;
}

/* Rows of one plane into the buffer, `bytes` from each. */
static uint8_t *CopyPlane(uint8_t *dst, const plane_t *p, int x_bytes, int y, int rows, int bytes)
{
    const uint8_t *src = p->p_pixels + (size_t)y * p->i_pitch + x_bytes;
    for (int r = 0; r < rows; r++) {
        memcpy(dst, src, bytes);
        dst += bytes;
        src += p->i_pitch;
    }
    return dst;
}

static void Display(vout_display_t *vd, picture_t *pic, subpicture_t *sub)
{
    VLC_UNUSED(sub);
    vout_display_sys_t *sys = vd->sys;
    const video_format_t *f = &vd->fmt;
    int w = f->i_visible_width & ~1, h = f->i_visible_height & ~1;
    int x = f->i_x_offset & ~1, y = f->i_y_offset & ~1;

    NDIlib_video_frame_v2_t v;
    memset(&v, 0, sizeof(v));
    v.xres = w;
    v.yres = h;
    v.FourCC = sys->fourcc;
    v.frame_rate_N = sys->frame_n;
    v.frame_rate_D = sys->frame_d;
    v.picture_aspect_ratio = sys->aspect;
    v.frame_format_type = NDIlib_frame_format_type_progressive;
    v.timecode = NDIlib_send_timecode_synthesize;

    if (sys->fourcc == NDIlib_FourCC_video_type_UYVY) {
        /* One plane: sent from the picture itself. */
        v.p_data = pic->p[0].p_pixels + (size_t)y * pic->p[0].i_pitch + (size_t)x * 2;
        v.line_stride_in_bytes = pic->p[0].i_pitch;
    } else {
        /* I420 or NV12: NDI wants the planes one after another, with the luma stride. */
        size_t need = (size_t)w * h * 3 / 2;
        if (sys->size < need) {
            free(sys->buf);
            sys->buf = malloc(need);
            sys->size = sys->buf ? need : 0;
        }
        if (!sys->buf) { picture_Release(pic); return; }
        uint8_t *d = CopyPlane(sys->buf, &pic->p[0], x, y, h, w);
        if (sys->fourcc == NDIlib_FourCC_video_type_I420) {
            d = CopyPlane(d, &pic->p[1], x / 2, y / 2, h / 2, w / 2);
            CopyPlane(d, &pic->p[2], x / 2, y / 2, h / 2, w / 2);
        } else {
            CopyPlane(d, &pic->p[1], x, y / 2, h / 2, w);
        }
        v.p_data = sys->buf;
        v.line_stride_in_bytes = w;
    }
    ndi->send_send_video_v2(sys->send, &v);
    picture_Release(pic);
}

static int Control(vout_display_t *vd, int query, va_list args)
{
    VLC_UNUSED(vd);
    VLC_UNUSED(args);
    switch (query) {
    case VOUT_DISPLAY_CHANGE_DISPLAY_SIZE:
    case VOUT_DISPLAY_CHANGE_DISPLAY_FILLED:
    case VOUT_DISPLAY_CHANGE_ZOOM:
    case VOUT_DISPLAY_CHANGE_SOURCE_ASPECT:
    case VOUT_DISPLAY_CHANGE_SOURCE_CROP:
        return VLC_SUCCESS; /* the picture is sent whole, whatever the window does */
    default:
        return VLC_EGENERIC;
    }
}

static int OpenVideo(vlc_object_t *obj)
{
    vout_display_t *vd = (vout_display_t *)obj;
    vout_display_sys_t *sys = calloc(1, sizeof(*sys));
    if (!sys) return VLC_ENOMEM;
    sys->send = Acquire(obj);
    if (!sys->send) { free(sys); return VLC_EGENERIC; }

    video_format_t fmt;
    video_format_ApplyRotation(&fmt, &vd->fmt);
    /* What NDI takes as it is; anything else VLC converts to UYVY. */
    switch (fmt.i_chroma) {
    case VLC_CODEC_I420:
    case VLC_CODEC_J420:
        fmt.i_chroma = VLC_CODEC_I420;
        sys->fourcc = NDIlib_FourCC_video_type_I420;
        break;
    case VLC_CODEC_NV12:
        sys->fourcc = NDIlib_FourCC_video_type_NV12;
        break;
    default:
        fmt.i_chroma = VLC_CODEC_UYVY;
        sys->fourcc = NDIlib_FourCC_video_type_UYVY;
        break;
    }
    sys->frame_n = vd->source.i_frame_rate ? (int)vd->source.i_frame_rate : 30000;
    sys->frame_d = vd->source.i_frame_rate ? (int)vd->source.i_frame_rate_base : 1001;
    sys->aspect = (fmt.i_sar_num && fmt.i_sar_den && fmt.i_visible_height)
        ? (float)fmt.i_visible_width * fmt.i_sar_num / ((float)fmt.i_visible_height * fmt.i_sar_den) : 0.f;

    vd->sys = sys;
    vd->fmt = fmt;
    vd->pool = Pool;
    vd->prepare = NULL;
    vd->display = Display;
    vd->control = Control;
    /* No window: the picture goes to the network. */
    vout_display_DeleteWindow(vd, NULL);
    msg_Dbg(obj, "NDI video %ux%u", fmt.i_visible_width, fmt.i_visible_height);
    return VLC_SUCCESS;
}

static void CloseVideo(vlc_object_t *obj)
{
    vout_display_t *vd = (vout_display_t *)obj;
    vout_display_sys_t *sys = vd->sys;
    if (sys->pool) picture_pool_Release(sys->pool);
    free(sys->buf);
    free(sys);
    Release();
}

/* ---- audio ---------------------------------------------------------------------------------------------------- */

struct aout_sys_t {
    NDIlib_send_instance_t send;
    int rate;
    int channels;
    float volume;
    bool mute;
};

static int Start(audio_output_t *aout, audio_sample_format_t *restrict fmt)
{
    aout_sys_t *sys = aout->sys;
    if (AOUT_FMT_SPDIF(fmt)) return VLC_EGENERIC; /* passthrough can't be sent as NDI */
    fmt->i_format = VLC_CODEC_FL32;
    if (aout_FormatNbChannels(fmt) == 0) {
        fmt->i_physical_channels = AOUT_CHANS_STEREO;
    }
    aout_FormatPrepare(fmt);
    sys->rate = fmt->i_rate;
    sys->channels = aout_FormatNbChannels(fmt);
    sys->send = Acquire(VLC_OBJECT(aout));
    return sys->send ? VLC_SUCCESS : VLC_EGENERIC;
}

static void Stop(audio_output_t *aout)
{
    aout_sys_t *sys = aout->sys;
    if (sys->send) Release();
    sys->send = NULL;
}

static void Play(audio_output_t *aout, block_t *block)
{
    aout_sys_t *sys = aout->sys;
    /* Each block goes at its time, so the sound and the picture arrive together. */
    if (block->i_pts != VLC_TS_INVALID && block->i_pts > mdate()) mwait(block->i_pts);
    float gain = sys->mute ? 0.f : sys->volume;
    if (gain != 1.f) {
        float *s = (float *)block->p_buffer;
        size_t n = (size_t)block->i_nb_samples * sys->channels;
        for (size_t i = 0; i < n; i++) s[i] *= gain;
    }
    NDIlib_audio_frame_interleaved_32f_t a;
    memset(&a, 0, sizeof(a));
    a.sample_rate = sys->rate;
    a.no_channels = sys->channels;
    a.no_samples = (int)block->i_nb_samples;
    a.timecode = NDIlib_send_timecode_synthesize;
    a.p_data = (float *)block->p_buffer;
    ndi->util_send_send_audio_interleaved_32f(sys->send, &a);
    block_Release(block);
}

static void Flush(audio_output_t *aout, bool wait)
{
    VLC_UNUSED(aout);
    VLC_UNUSED(wait); /* nothing is held back */
}

static int VolumeSet(audio_output_t *aout, float volume)
{
    aout->sys->volume = volume;
    aout_VolumeReport(aout, volume);
    return 0;
}

static int MuteSet(audio_output_t *aout, bool mute)
{
    aout->sys->mute = mute;
    aout_MuteReport(aout, mute);
    return 0;
}

static int OpenAudio(vlc_object_t *obj)
{
    audio_output_t *aout = (audio_output_t *)obj;
    aout_sys_t *sys = calloc(1, sizeof(*sys));
    if (!sys) return VLC_ENOMEM;
    sys->volume = 1.f;
    aout->sys = sys;
    aout->start = Start;
    aout->stop = Stop;
    aout->time_get = NULL;
    aout->play = Play;
    aout->pause = NULL;
    aout->flush = Flush;
    aout->volume_set = VolumeSet;
    aout->mute_set = MuteSet;
    aout->device_select = NULL;
    aout_VolumeReport(aout, 1.f);
    aout_MuteReport(aout, false);
    return VLC_SUCCESS;
}

static void CloseAudio(vlc_object_t *obj)
{
    audio_output_t *aout = (audio_output_t *)obj;
    free(aout->sys);
}
