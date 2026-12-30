#!/usr/bin/env bash
#
# Installs Playwright's browsers and the system packages they need on a GitHub-hosted Ubuntu runner.
# Run it in a directory with @playwright/test installed. Takes the arguments of `playwright install`.
#
# This is `playwright install --with-deps`, with a time limit for the system packages. The runners download them from
# azure.archive.ubuntu.com, which sometimes slows down to as little as 30 kB/s, and then the 140 MB for all browsers
# take between 7 and more than 25 minutes instead of a few seconds. apt switches to the next mirror only when a mirror
# fails or stalls, not when it's slow, so we switch when the time is up. apt keeps the packages it has downloaded.
set -euo pipefail

playwright=node_modules/.bin/playwright
mirrors=/etc/apt/apt-mirrors.txt

# `install-deps` takes the browsers, but not options such as `--only-shell`
browsers=()
for arg in "$@"; do
	[[ "$arg" == --* ]] || browsers+=("$arg")
done

# Everything runs as root, so that `timeout` can stop apt too
install_deps() {
	sudo env "PATH=$PATH" timeout --kill-after=10s "$1" "$playwright" install-deps "${browsers[@]}"
}

if ! install_deps 2m; then
	echo "::notice::Installing the system packages failed or took more than 2 minutes. Trying again without the Azure mirror."
	sudo sed -i '/azure\.archive\.ubuntu\.com/d' "$mirrors"
	cat "$mirrors"
	# Finishes what a stopped installation left behind
	sudo dpkg --configure -a
	install_deps 5m
fi

"$playwright" install "$@"
