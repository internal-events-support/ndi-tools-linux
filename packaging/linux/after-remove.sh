#!/bin/bash
# electron-builder's own steps (its after-remove template), then taking the NDI plugin out of VLC.

# Delete the link to the binary
# update-alternatives --remove <name> <path>: 'path' must be the registered alternative binary,
# not the generic symlink — see https://man7.org/linux/man-pages/man1/update-alternatives.1.html
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove '${executable}' '/opt/${sanitizedProductName}/${executable}'
else
    rm -f '/usr/bin/${executable}'
fi

APPARMOR_PROFILE_DEST='/etc/apparmor.d/${executable}'

# Remove and unload apparmor profile.
if [ -f "$APPARMOR_PROFILE_DEST" ]; then
  # Unload the profile from the running kernel before deleting the file so the
  # policy is not left enforced until the next reboot.  Mirror the chroot guard
  # used in the after-install script — live AppArmor operations are not
  # meaningful inside a chroot.
  # https://wiki.debian.org/AppArmor/HowToUse
  if apparmor_status --enabled > /dev/null 2>&1; then
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
    fi
  fi
  rm -f "$APPARMOR_PROFILE_DEST"
fi
# NDI for VLC. Only when the app is being removed, not upgraded (dpkg runs this with "upgrade" then).
if [ "$1" = remove ] || [ "$1" = purge ]; then
  for plugins in /usr/lib/*/vlc/plugins /usr/lib/vlc/plugins; do
    [ -f "$plugins/video_output/libndi_plugin.so" ] || continue
    rm -f "$plugins/video_output/libndi_plugin.so"
    cache="$(dirname "$plugins")/vlc-cache-gen"
    [ -x "$cache" ] && "$cache" "$plugins" >/dev/null 2>&1 || true
  done
fi
