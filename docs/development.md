# Development

## Building

You need Node 22, a C++ compiler, VLC's plugin headers (`libvlccore-dev`) and the NDI SDK for Linux:

```bash
npm ci
bash node_modules/@neriftafu/app-core/native/ndi/fetch-sdk-linux.sh . ~/.cache/ndi-sdk   # accepts the NDI SDK licence
npm run build          # the NDI and V4L2 addons, the app, and the VLC plugin
npm start
npm test
npm run dist:linux     # AppImage and .deb in release/
```

The SDK script puts libndi, NDI's discovery server and NDI's recorder (`ndi-record`) in `ndi-runtime/`. The packages carry them in `resources/ndi`.

Shared code (the design system, UI kit, NDI addon and updater) comes from [neriftafu-app-core](https://github.com/internal-events-support/neriftafu-app-core).

## How it works

| Part | Where |
|---|---|
| Main process: windows, settings, the NDI source list, Access Manager's file, the discovery server, recordings, web control | `src/main/` |
| Tool windows: each tool is a page, with NDI and the virtual camera writer from the preload (`window.native`) | `src/ui/`, `src/preload.ts` |
| Video in the windows: WebGL2, UYVY or BGRA straight from NDI, BT.709 in the shader | `src/ui/video.ts` |
| Virtual cameras: v4l2loopback, written by a small addon | `native/v4l2/`, `src/main/webcam.ts` |
| NDI for VLC: a VLC 3 video and audio output | `vlc/` |
| Router: NDI routing sources, from the core's addon | `src/ui/router.ts` |
| Bridge: AES-256-GCM over TCP (`bridge-net.ts`), WebCodecs H.264 and Opus in the window | `src/main/bridge-net.ts`, `src/ui/bridge.ts` |

On Wayland the windows run under XWayland (`--ozone-platform=x11`, from the menu entry, or the app starts itself again with it), so Studio Monitor can stay on top. Screen capture still goes through the desktop's portal.

## Releasing

```bash
npm version <patch|minor|major> && git push --follow-tags
```

The Release workflow builds the packages, checks they carry libndi, the discovery server, the recorder and the VLC plugin, and that the app starts. It then publishes them with `latest-linux.yml`, where installed copies look for updates.

When the core changes, tag it first and point `package.json` at the new tag.
