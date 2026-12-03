# NDI Tools for Linux

NDI tools for Linux computers, in the same style as the other neriftafu apps. One app with a launcher; each tool
opens in its own window, and several can run at once.

| Tool | What it does |
|---|---|
| **Studio Monitor** | Watch and listen to an NDI source, or a **multiviewer** of 2 to 16 (click a tile to hear it, double-click to see it alone, right-click to choose its source). Its settings are NDI Studio Monitor's: **video** (delay, lowest latency, deinterlacing, low bandwidth, alpha and checkerboard, flips, safe areas, centre cross, the source's tally, connection reliability), **audio** (output, gain, delay, meter scale and channels, which channels go to the speakers), **output** (full screen on a chosen screen, 1:1, no border, quarters of the screen, always on top, sending what it shows as NDI, an overlay source as picture in picture or by its alpha), **recording** with NDI's recorder, and **web control** from a browser on another computer or phone. |
| **Screen Capture** | Send a screen, a window or a camera on this computer as an NDI source, with this computer's sound or a microphone. On Wayland the desktop asks what to share. |
| **Test Patterns** | All of NDI Test Patterns' patterns (601 and 709 bars, colour fields and windows, IRE fields and steps, multibursts, zone plates, pixel and needle patterns, ramps, crosshatch…), plus EBU and 100% bars, a checkerboard, a colour, a name slate and your own picture; with timecode, a frame counter, a moving box and a sync flash, and 1 kHz tone, left/right ident or a sync beep at a chosen level. |
| **Webcam Input** | Up to four NDI sources as webcams (“NDI Webcam 1” to “4”) and microphones (“NDI Webcam Audio 1” to “4”) in video-call apps and browsers: one window each. |
| **Access Manager** | NDI's settings for every app on this computer: groups, discovery servers, other computers to find sources on, how NDI receives (Reliable UDP, multi-TCP, UDP, TCP), multicast and network adapters. Saves as you go. |
| **Router** | Four NDI sources of your own, each switched to any of eight chosen sources (and six presets), like NDI Router: receivers are moved across by NDI, nothing is re-encoded. |
| **Bridge** | NDI sources to and from another NDI Tools for Linux, over the internet or between networks: one side hosts, the other joins with the same key. Each side shares the sources it chooses; the other gets the ones it turns on as NDI sources of its own. H.264 and Opus, encrypted. (Only with NDI Tools for Linux: NDI's own Bridge protocol isn't open.) |
| **Discovery Server** | Runs NDI's discovery server, for networks where sources aren't found on their own. |
| **NDI for VLC** | A VLC plugin that sends what VLC plays, picture and sound, as an NDI source. |

Settings has an Activity log (sources found and lost, and anything that went wrong) and Updates. Installed copies
update themselves from this repository's releases.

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
(“Enroll MOK”). Then press **Set up the virtual cameras** in Webcam Input; it makes four. The virtual microphone needs `pactl`
(`pulseaudio-utils`), which the `.deb` recommends.

## Bridge across the internet

The hosting side needs a TCP port others can reach: on a home or office network, forward it (5990 unless changed)
on the router to the hosting computer. Both sides enter the same key (8 characters or more). Pictures are sent at
up to the chosen rate (3 to 30 Mb/s for 1080p30, less for smaller pictures); when the line can't keep up, pictures
are dropped until the next key frame rather than shown broken.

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
