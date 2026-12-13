#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$ROOT/../.." && pwd)"
SVG="$ROOT/svg"
OUT="$(mktemp -d "${TMPDIR:-/tmp}/hapi-brand.XXXXXX")"

cleanup() {
    rm -rf "$OUT"
}
trap cleanup EXIT

command -v magick >/dev/null 2>&1 || {
    echo "ImageMagick (magick) is required" >&2
    exit 1
}

mkdir -p "$OUT/web" "$OUT/native/android" "$OUT/native/ios"

render() {
    local source="$1"
    local size="$2"
    local target="$3"
    magick -background none "$source" -resize "${size}x${size}" -depth 8 -strip "PNG32:$target"
}

render_rgb() {
    local source="$1"
    local size="$2"
    local target="$3"
    magick \
        -background '#FFF8F8' \
        "$source" \
        -resize "${size}x${size}" \
        -alpha remove \
        -alpha off \
        -colorspace sRGB \
        -type TrueColor \
        -depth 8 \
        -strip \
        "PNG24:$target"
}

render_round() {
    local source="$1"
    local size="$2"
    local target="$3"
    local radius=$((size / 2))

    magick \
        -background none \
        "$source" \
        -resize "${size}x${size}" \
        \( -size "${size}x${size}" canvas:none -fill white -draw "circle ${radius},${radius} ${radius},0" \) \
        -alpha off \
        -compose CopyOpacity \
        -composite \
        -depth 8 \
        -strip \
        "PNG32:$target"
}

copy_asset() {
    local source="$1"
    local target="$2"
    mkdir -p "$(dirname "$target")"
    cp "$source" "$target"
}

# Favicon optical sizes. The 16px master intentionally simplifies the
# handoff ports; 32px and above retain their negative angle brackets.
render "$SVG/hapi-tiny.svg" 16 "$OUT/web/favicon-16x16.png"
for size in 32 48; do
    render "$SVG/hapi-small.svg" "$size" "$OUT/web/favicon-${size}x${size}.png"
done

magick \
    "$OUT/web/favicon-16x16.png" \
    "$OUT/web/favicon-32x32.png" \
    "$OUT/web/favicon-48x48.png" \
    "$OUT/web/favicon.ico"

# The marketing website retains the upstream Apple touch icon.
render_rgb "$SVG/hapi-small.svg" 180 "$OUT/web/hapi-pwa-180x180.png"

# Android legacy launcher assets. API 26+ adaptive and Android 13+ themed
# vector layers remain native resources under android/app/src/main/res/.
while IFS=: read -r density size; do
    directory="$OUT/native/android/mipmap-$density"
    mkdir -p "$directory"
    render "$SVG/hapi-small.svg" "$size" "$directory/ic_launcher.png"
    render_round "$SVG/hapi-app-icon.svg" "$size" "$directory/ic_launcher_round.png"
done <<'EOF'
mdpi:48
hdpi:72
xhdpi:96
xxhdpi:144
xxxhdpi:192
EOF

# Legacy iOS/App Store fallback: opaque RGB, no alpha channel. Xcode 26 uses
# the layered AppIcon.icon package copied below instead.
render_rgb "$SVG/hapi-small.svg" 1024 "$OUT/native/ios/AppIcon.png"

# Inkite Web/PWA. The monochrome path also supplies the inline UI mark.
WEB="$REPO_ROOT/web/public"
{
    echo '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="218 -157 1128 1128" fill="white">'
    echo '    <title>Inkite</title>'
    echo '    <rect x="218" y="-157" width="1128" height="1128" rx="246" fill="#08090a"/>'
    sed -n '/<path id="inkite"/,/\/>/p' "$WEB/mask-icon.svg"
    echo '</svg>'
} > "$OUT/web/inkite.svg"
copy_asset "$OUT/web/inkite.svg" "$WEB/icon.svg"
for size in 16 32 48; do
    render "$WEB/icon.svg" "$size" "$OUT/web/inkite-$size.png"
done
magick "$OUT/web/inkite-16.png" "$OUT/web/inkite-32.png" "$OUT/web/inkite-48.png" "$WEB/favicon.ico"

# Use more of the home screen tile, keeping the wing tips inside the
# circular safe area on launchers that apply their own mask.
sed 's/218 -157 1128 1128/270 -105 1024 1024/' "$WEB/icon.svg" > "$OUT/web/inkite-app.svg"
sed 's/218 -157 1128 1128/172 -203 1220 1220/' "$WEB/icon.svg" > "$OUT/web/inkite-maskable.svg"
for size in 16 24 32 48 64 180 192 512; do
    magick -background '#08090a' "$OUT/web/inkite-app.svg" -resize "${size}x${size}" -alpha remove -depth 8 -strip "PNG24:$OUT/web/inkite-$size.png"
    if [[ $size == 180 ]]; then
        copy_asset "$OUT/web/inkite-$size.png" "$WEB/apple-touch-icon-180x180.png"
    else
        copy_asset "$OUT/web/inkite-$size.png" "$WEB/pwa-${size}x${size}.png"
    fi
done
for size in 192 512; do
    magick -background '#08090a' "$OUT/web/inkite-maskable.svg" -resize "${size}x${size}" -alpha remove -depth 8 -strip "PNG24:$WEB/pwa-maskable-${size}x${size}.png"
done

# Documentation and marketing website.
copy_asset "$OUT/web/favicon.ico" "$REPO_ROOT/docs/public/favicon.ico"
copy_asset "$SVG/hapi-mark.svg" "$REPO_ROOT/docs/public/logo.svg"
copy_asset "$OUT/web/favicon.ico" "$REPO_ROOT/website/public/favicon.ico"
copy_asset "$SVG/hapi-small.svg" "$REPO_ROOT/website/public/icon.svg"
copy_asset "$SVG/hapi-mark.svg" "$REPO_ROOT/website/public/logo.svg"
copy_asset "$OUT/web/hapi-pwa-180x180.png" "$REPO_ROOT/website/public/apple-touch-icon-180x180.png"

# Native application assets.
while IFS=: read -r density _size; do
    source="$OUT/native/android/mipmap-$density"
    target="$REPO_ROOT/android/app/src/main/res/mipmap-$density"
    copy_asset "$source/ic_launcher.png" "$target/ic_launcher.png"
    copy_asset "$source/ic_launcher_round.png" "$target/ic_launcher_round.png"
done <<'EOF'
mdpi:48
hdpi:72
xhdpi:96
xxhdpi:144
xxxhdpi:192
EOF

copy_asset \
    "$OUT/native/ios/AppIcon.png" \
    "$REPO_ROOT/ios/Hapi/Assets.xcassets/AppIcon.appiconset/AppIcon.png"
copy_asset \
    "$SVG/hapi-optical-mark.svg" \
    "$REPO_ROOT/ios/Hapi/AppIcon.icon/Assets/hapi-optical-mark.svg"

echo "Synced HAPI brand assets from $ROOT"
