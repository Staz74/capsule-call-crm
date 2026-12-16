"""Extract transparent, consistently anchored animation frames from source sheets."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1] / "assets/hwang-choon/sprites"
SHEETS = {"walk": (4, 2), "look": (3, 3), "sit": (4, 3)}

def clean_cell(cell):
    # Keep the principal connected drawing and discard stray isolated pixels.
    a = cell.getchannel("A")
    w, h = cell.size
    pixels = a.load()
    seen = set()
    largest = []
    for y in range(h):
        for x in range(w):
            if (x, y) in seen or pixels[x, y] < 32:
                continue
            seen.add((x, y))
            stack, component = [(x, y)], []
            while stack:
                u, v = stack.pop()
                component.append((u, v))
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    i, j = u + dx, v + dy
                    if 0 <= i < w and 0 <= j < h and (i, j) not in seen and pixels[i, j] >= 32:
                        seen.add((i, j))
                        stack.append((i, j))
            if len(component) > len(largest):
                largest = component
    mask = Image.new("L", cell.size)
    out = mask.load()
    for x, y in largest:
        out[x, y] = pixels[x, y]
    cell.putalpha(mask)
    return cell.crop(mask.getbbox())

for name, (cols, rows) in SHEETS.items():
    sheet = Image.open(ROOT / "sources" / (name + ".png")).convert("RGBA")
    w, h = sheet.size
    frames = []
    for row in range(rows):
        for col in range(cols):
            bounds = (round(col*w/cols), round(row*h/rows), round((col+1)*w/cols), round((row+1)*h/rows))
            frames.append(clean_cell(sheet.crop(bounds)))
    scale = 173 / max(f.height for f in frames)
    destination = ROOT / name
    destination.mkdir(parents=True, exist_ok=True)
    for index, frame in enumerate(frames):
        frame = frame.resize((round(frame.width*scale), round(frame.height*scale)), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (200, 200))
        canvas.alpha_composite(frame, ((200-frame.width)//2, 194-frame.height))
        canvas.save(destination / f"{index:02}.webp", lossless=True, method=6)

# A review sheet uses the exact exported frames, in playback order.
labels = {
    "walk": ["contact R", "weight R", "pass L", "reach L", "contact L", "weight L", "pass R", "reach R"],
    "look": ["center", "upper left", "up", "upper right", "left", "right", "lower left", "down", "lower right"],
    "sit": ["stand", "bored", "crouch", "balance", "lower", "contact", "bounce", "seated", "lean", "forward", "push", "stand"],
}
sheet = Image.new("RGB", (8 * 145, 850), "#241322")
draw = ImageDraw.Draw(sheet)
font = ImageFont.load_default(size=13)
y = 8
for kind, captions in labels.items():
    draw.text((12, y), kind.upper(), font=font, fill="#ff9acb")
    y += 22
    for i, caption in enumerate(captions):
        x, row = (i % 8) * 145, i // 8
        frame = Image.open(ROOT / kind / f"{i:02}.webp").convert("RGBA").resize((130, 130), Image.Resampling.LANCZOS)
        top = y + row * 150
        sheet.paste(frame, (x + 7, top), frame)
        draw.text((x + 7, top + 130), f"{i:02} {caption}", font=font, fill="#fff4fa")
    y += ((len(captions) + 7) // 8) * 150 + 10
sheet.crop((0, 0, sheet.width, y)).save(ROOT / "poses.png")
