# NDI Tools for Linux

NDI tools for Linux computers, in the same style as the other neriftafu apps. One app with a launcher; each tool
opens in its own window, and several can run at once.

| Tool | What it does |
|---|---|
| **Studio Monitor** | Watch and listen to an NDI source, full screen if wanted, with sound meters, safe areas and a centre cross. **Multiviewer mode** shows 2 to 16 sources in a layout (2 side by side, 2×2, 1 large + 5, 3×3, 1 large + 7, 2 large + 8, 4×4): click a tile to hear it, double-click to see it alone, right-click to choose its source. Open as many monitor windows as you like. |
| **Screen Capture** | Send a screen, a window or a camera on this computer as an NDI source, with this computer's sound or a microphone. On Wayland the desktop asks what to share. |
| **Test Patterns** | Send SMPTE, EBU and 100% bars, a grey ramp, crosshatch, checkerboard, zone plate or a colour, with timecode, a frame counter, a moving box and a sync flash, plus 1 kHz tone, left/right ident or a sync beep. |
| **Webcam Input** | Use an NDI source as a webcam (“NDI Webcam”) and microphone (“NDI Webcam Audio”) in video-call apps and browsers. |
| **Access Manager** | NDI's settings for every app on this computer: groups, discovery servers, other computers to find sources on, how NDI receives (Reliable UDP, multi-TCP, UDP, TCP), multicast and network adapters. |
| **NDI for VLC** | A VLC plugin that sends what VLC plays — picture and sound — as an NDI source. |

Settings has the NDI library's version, an Activity log (sources found and lost, and anything that went wrong) and
Updates. Installed copies update themselves from this repository's releases.

## Installing

Download the `.deb` (Ubuntu, Debian) or the AppImage from the
[latest release](https://github.com/internal-events-support/ndi-tools-linux/releases/latest).

```bash
sudo apt install ./NDI-Tools-for-Linux-amd64.deb
```

The AppImage needs FUSE 2, which Ubuntu 24.04 and later don't have by default:

```bash
sudo apt install libfuse2t64
```

The app carries the NDI library: Linux has no NDI runtime to install. The `.deb` also puts the NDI plugin into VLC
(VLC 3 from apt; VLC from the Snap store can't load outside plugins). From the AppImage, NDI for VLC installs the
plugin itself.

### The virtual webcam

Webcam Input's camera is a `v4l2loopback` device. Some kernels have it already; otherwise install it:

```bash
sudo apt install v4l2loopback-dkms
```

With Secure Boot on, the install asks for a password and the next restart asks for it again on a blue screen
(“Enroll MOK”). Then press **Set up the virtual camera** in Webcam Input. The virtual microphone needs `pactl`
(`pulseaudio-utils`), which the `.deb` recommends.

## Using NDI for VLC

Once the plugin is in, either:

- in **NDI for VLC**, turn on *Always send to NDI*, or press *Choose files…* to play files as NDI, or
- in VLC: Tools › Preferences › Show all › Video › Output modules › *NDI video output*, and Audio › Output modules ›
  *NDI audio output*, or
- from a terminal: `vlc --vout=ndi --aout=ndi --ndi-name="Stage left" file.mp4`

## Building

Needs Node 22, a C++ compiler, VLC's plugin headers (`libvlccore-dev`) and the NDI SDK for Linux:

```bash
npm ci
bash node_modules/@neriftafu/app-core/native/ndi/fetch-sdk-linux.sh . ~/.cache/ndi-sdk   # accepts the NDI SDK licence
npm run build          # the NDI and V4L2 addons, the app, and the VLC plugin
npm start
npm test
npm run dist:linux     # AppImage and .deb in release/
```

Shared code (the design system, UI kit, NDI addon, updater) comes from
[neriftafu-app-core](https://github.com/internal-events-support/neriftafu-app-core).

## Releasing

```bash
npm version <patch|minor|major> && git push --follow-tags
```

The Release workflow builds the packages, checks they carry libndi and the VLC plugin and that the app starts, and
publishes them with `latest-linux.yml`, where installed copies look for updates.

NDI® is a registered trademark of Vizrt NDI AB. This app is not made or endorsed by Vizrt.
