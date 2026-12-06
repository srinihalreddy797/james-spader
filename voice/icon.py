"""Draws the Ultron icon (a red ring with a glowing core) so no image file needs to be shipped."""
from PIL import Image, ImageDraw


def make_icon(size=64):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = size // 16
    d.ellipse([pad, pad, size - pad, size - pad], fill=(20, 6, 8, 255), outline=(230, 30, 40, 255), width=max(2, size // 12))
    core = size // 4
    d.ellipse([size // 2 - core // 2, size // 2 - core // 2, size // 2 + core // 2, size // 2 + core // 2], fill=(255, 60, 60, 255))
    return img


if __name__ == "__main__":
    import sys
    make_icon(256).save(sys.argv[1], sizes=[(16, 16), (32, 32), (48, 48), (256, 256)])
