from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def main():
    res = Path(__file__).resolve().parent.parent / "app/src/main/res"
    out = res / "mipmap-xxxhdpi"
    out.mkdir(parents=True, exist_ok=True)
    size = 432
    image = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gradient = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gd = ImageDraw.Draw(gradient)
    for y in range(64, 368):
        for x in range(64, 368):
            t = ((x - 64) + (368 - y)) / 608
            r = int(242 + (141 - 242) * t)
            g = int(242 + (141 - 242) * t)
            b = int(242 + (141 - 242) * t)
            gd.point((x, y), fill=(r, g, b, 255))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((64, 64, 368, 368), radius=82, fill=255)
    image.paste(gradient, (0, 0), mask)
    draw = ImageDraw.Draw(image)
    font_path = Path(r"C:\Windows\Fonts\segoeuib.ttf")
    font = ImageFont.truetype(str(font_path), 212) if font_path.exists() else ImageFont.load_default()
    box = draw.textbbox((0, 0), "W", font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    draw.text(((size - tw) / 2 - box[0], (size - th) / 2 - box[1] - 3), "W", font=font, fill=(17, 17, 17, 255))
    image.save(out / "ic_launcher_foreground.png")
    print(out / "ic_launcher_foreground.png")


if __name__ == "__main__":
    main()
