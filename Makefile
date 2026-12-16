# lil-chromium — build & install
# Usage: make install, then load extension/ unpacked in your browser (see README).
#
# make next builds and installs a second app, "Lil Chromium Next", that runs
# beside the stable one and shares nothing with it (scripts/channel.sh).

LSREGISTER := /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

export LIL_CHANNEL

.PHONY: app install-app install-host install next uninstall-next clean

app:
	bash scripts/bundle-app.sh

install-app:
	bash scripts/install-app.sh

install-host:
	bash scripts/install-host.sh

install: app install-app install-host
	@echo ""
	@echo "Next: load the extension (README step 3), then set default browser from the menu bar icon."

next:
	$(MAKE) app install-app install-host LIL_CHANNEL=next

uninstall-next:
	LIL_CHANNEL=next bash scripts/uninstall-channel.sh

clean:
	rm -rf mac/.build mac/build
