# NDI for VLC: builds out/libndi_plugin.so against VLC 3's plugin headers (Debian/Ubuntu: libvlccore-dev) and the
# NDI SDK's headers (NDI_SDK_DIR/include, from the core's fetch-sdk-linux.sh).
#   make            build
#   make install    copy into this computer's VLC and refresh its plugin list (needs root)
NDI_SDK_DIR ?= $(HOME)/.cache/ndi-sdk
VLC_CFLAGS := $(shell pkg-config --cflags vlc-plugin)
VLC_INC := $(shell pkg-config --variable=includedir vlc-plugin)/vlc/plugins
PLUGINS := $(shell pkg-config --variable=pluginsdir vlc-plugin)
# Debian and Ubuntu's VLC names its plugin ABI 3_0_0ft64: the plugin answers to that and to 3_0_0f.
T64 := $(shell grep -q '3_0_0ft64' $(VLC_INC)/vlc_plugin.h 2>/dev/null && echo -DVLC_T64)

CFLAGS += -std=gnu11 -O2 -fPIC -Wall -Wextra -Wno-unused-parameter -Wno-missing-field-initializers \
	-DMODULE_STRING=\"ndi\" -DMODULE_NAME=ndi $(T64) $(VLC_CFLAGS) -I$(NDI_SDK_DIR)/include
# Only libvlccore and libdl: libndi is opened when the plugin is used, so VLC still starts without it.
LDFLAGS += -shared -Wl,--no-undefined -Wl,-z,defs
LDLIBS += -lvlccore -ldl

out/libndi_plugin.so: ndi_vlc.c
	@test -f $(NDI_SDK_DIR)/include/Processing.NDI.Lib.h || { echo "NDI SDK headers not in $(NDI_SDK_DIR)/include: set NDI_SDK_DIR" >&2; exit 1; }
	@mkdir -p out
	$(CC) $(CFLAGS) $(LDFLAGS) -o $@ $< $(LDLIBS)

install: out/libndi_plugin.so
	install -D -m 0644 out/libndi_plugin.so $(DESTDIR)$(PLUGINS)/video_output/libndi_plugin.so
	-$(PLUGINS)/../vlc-cache-gen $(PLUGINS)

clean:
	rm -rf out

.PHONY: install clean
