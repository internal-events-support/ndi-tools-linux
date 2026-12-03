// Packaging, from the settings every neriftafu app shares. Linux only: an AppImage and a .deb.
//
// The packages carry libndi.so from the NDI SDK (Linux has no NDI runtime to install): put it in ndi-runtime/ first
// (the core's fetch-sdk-linux.sh does) and the app loads it from resources/ndi. They also carry the NDI plugin for
// VLC (vlc/out, from `make -C vlc`), which the .deb puts into VLC when it installs.
const { builderConfig } = require('@neriftafu/app-core/build');

module.exports = builderConfig({
  appId: 'com.neriftafu.ndi-tools-linux',
  productName: 'NDI Tools for Linux',
  repo: 'ndi-tools-linux',
  artifact: 'NDI-Tools-for-Linux-Setup',
  linuxName: 'ndi-tools-linux',
  category: 'AudioVideo',
  extra: {
    files: ['dist/**/*', '!dist/**/*.map', 'static/**/*', 'build/Release/*.node', 'package.json'],
    asarUnpack: ['build/Release/*.node'],
    linux: {
      target: [{ target: 'AppImage', arch: ['x64'] }, { target: 'deb', arch: ['x64'] }],
      // X11 windows on Wayland too, so Studio Monitor can stay on top (see main.ts).
      executableArgs: ['--ozone-platform=x11'],
      extraResources: [
        { from: 'ndi-runtime', to: 'ndi', filter: ['libndi.so*', 'ndi-discovery-server', 'ndi-record'] },
        { from: 'vlc/out', to: 'vlc', filter: ['*.so'] },
      ],
    },
    deb: {
      afterInstall: 'packaging/linux/after-install.sh',
      afterRemove: 'packaging/linux/after-remove.sh',
      // The virtual microphone needs pactl. The virtual webcam's v4l2loopback and VLC are optional, and suggested only:
      // v4l2loopback-dkms builds a kernel module, which with Secure Boot stops the install to ask for a key password,
      // and many kernels have the module already. Webcam Input says how to add it.
      recommends: ['pulseaudio-utils'],
      fpm: ['--deb-suggests', 'vlc', '--deb-suggests', 'v4l2loopback-dkms'],
    },
  },
});
