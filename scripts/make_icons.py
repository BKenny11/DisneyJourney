#!/usr/bin/env python3
"""Draws the home screen icons (pure Python, no image libraries) and embeds the
iPhone icon into public/index.html as a data URI. iOS fetches the touch icon
without the Cloudflare Access cookie, so a normal URL would be blocked."""
import base64, pathlib, re, struct, zlib

PUBLIC = pathlib.Path(__file__).resolve().parent.parent / "public"


def lerp(a, b, t):
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


def sparkle(x, y, cx, cy, r):
    return (abs(x - cx) / r) ** 0.62 + (abs(y - cy) / r) ** 0.62 <= 1


def pixel(u, v, scale):
    top, mid, bottom = (79, 160, 255), (10, 102, 240), (9, 52, 150)
    t = (u * 0.35 + v * 0.65)
    c = lerp(top, mid, t * 2) if t < 0.5 else lerp(mid, bottom, (t - 0.5) * 2)
    glow = max(0.0, 1 - ((u - 0.22) ** 2 + (v - 0.08) ** 2) ** 0.5 / 0.75)
    c = lerp(c, (255, 255, 255), glow * 0.32)
    # map into the artwork's own coordinates so maskable icons get a safe margin
    x, y = 0.5 + (u - 0.5) / scale, 0.5 + (v - 0.5) / scale
    if sparkle(x, y, 0.47, 0.53, 0.37) or sparkle(x, y, 0.75, 0.25, 0.14):
        c = lerp((255, 255, 255), (222, 235, 255), max(0.0, min(1.0, (y - 0.35) * 1.8)))
    return c


def png(size, scale=1.0, ss=3):
    rows = bytearray()
    for py in range(size):
        rows.append(0)
        for px in range(size):
            acc = [0.0, 0.0, 0.0]
            for sy in range(ss):
                for sx in range(ss):
                    c = pixel((px + (sx + .5) / ss) / size, (py + (sy + .5) / ss) / size, scale)
                    for i in range(3):
                        acc[i] += c[i]
            rows += bytes(round(a / (ss * ss)) for a in acc)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b""))


if __name__ == "__main__":
    out = PUBLIC / "icons"
    out.mkdir(exist_ok=True)
    (out / "icon-192.png").write_bytes(png(192))
    (out / "icon-512.png").write_bytes(png(512))
    (out / "icon-maskable-512.png").write_bytes(png(512, scale=0.78))
    touch = png(180)
    (out / "apple-touch-icon.png").write_bytes(touch)
    html = (PUBLIC / "index.html").read_text()
    uri = "data:image/png;base64," + base64.b64encode(touch).decode()
    html, n = re.subn(r'(<link rel="apple-touch-icon" href=")[^"]*(")', lambda m: m[1] + uri + m[2], html)
    assert n == 1, "apple-touch-icon link not found"
    (PUBLIC / "index.html").write_text(html)
    print("icons written; touch icon", len(touch), "bytes")
