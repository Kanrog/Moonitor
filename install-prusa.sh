#!/bin/bash

# Moonitor - optional camera bridge for Prusa printers
# Downloads go2rtc (https://github.com/AlexxIT/go2rtc) into Moonitor's own bin folder.

set -e

VERSION="v1.11.0"
cd "$(dirname "${BASH_SOURCE[0]}")"

case "$(uname -s)-$(uname -m)" in
    Linux-x86_64)        FILE="go2rtc_linux_amd64.tar.gz"; SHA="74935ae97526ed80380acb4e494f9f9799e7921f2bfd7393d0562df590f2b5ed" ;;
    Linux-aarch64)       FILE="go2rtc_linux_arm64.tar.gz"; SHA="c0d8a9398ec4e2b2ebf0c3de8b0e86545e2bc29bdd9344a41ecd05866ae063c1" ;;
    Linux-armv7l)        FILE="go2rtc_linux_arm.tar.gz"; SHA="56a384dff2716f3079c02e423f2878faaba0d62b50178773b93885668a9ded12" ;;
    Linux-armv6l)        FILE="go2rtc_linux_armv6.tar.gz"; SHA="b25ddf781b04df7282cb57b65fe3f6e40f5fc93184e3de115e9685577c9c74ac" ;;
    Linux-i686)          FILE="go2rtc_linux_386.tar.gz"; SHA="fc735b4d8ad1e3ed647779413f0e479c9de6c51341fa14e60159edc92f6ec4d7" ;;
    *) echo "Sorry, there is no camera bridge for this system ($(uname -s) $(uname -m))."; exit 1 ;;
esac

mkdir -p bin
TMP="$(mktemp -d bin/download.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

echo "Downloading go2rtc $VERSION..."
curl -fL --progress-bar -o "$TMP/go2rtc.tar.gz" "https://github.com/AlexxIT/go2rtc/releases/download/$VERSION/$FILE"

echo "Checking the download..."
echo "$SHA  $TMP/go2rtc.tar.gz" | sha256sum -c - > /dev/null

tar -xzf "$TMP/go2rtc.tar.gz" -C "$TMP" "${FILE%.tar.gz}"
chmod +x "$TMP/${FILE%.tar.gz}"
mv -f "$TMP/${FILE%.tar.gz}" bin/go2rtc

echo -e "\e[1;32mCamera bridge installed.\e[0m Reload Moonitor in your browser to use it."
