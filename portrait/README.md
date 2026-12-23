# Perlin Flow Portrait

Turns a portrait photo into a line drawing made of flowing strokes that draws itself from a blank sheet, and exports it as an animated SVG, an animated GIF or a PNG.

It's the companion to the cover generator one folder up, with the same colours, font and controls. Use **Cover** and **Portrait** at the top of either page to switch between them.

Open `index.html` in a browser. It works straight from disk; no server or build step. Fira Code loads from Google Fonts when you're online, and the page falls back to a system monospace font offline.

## How it works

1. **Tone.** The photo is converted to greyscale, given a local contrast boost, and sharpened. Dark areas get dense, heavy strokes; light areas get sparse, thin ones.
2. **Flow field.** Two layers of Perlin noise set the direction of every stroke. Near strong edges in the photo (glasses, jaw, hairline), the direction bends toward the edge, so the likeness survives the swirl. The "Follow contours" slider sets how much.
3. **Streamlines.** Strokes are traced through the field and kept a set distance apart, closer together in dark areas. The background, and the brightest highlights such as teeth or glare, get no strokes.
4. **Animation.** The drawing builds itself: every stroke grows from its start to its end, in the direction of the flow, until the finished portrait is on the sheet, and then it stops. **Replay** plays it again. The **Animation** settings set how long it takes, how far the strokes are staggered, and the order they appear in: darkest first (like a photo developing), from the centre, top to bottom, or random.

The same seed and settings always give the same drawing.

## Animated GIF

**Download GIF** records the animation frame by frame, from the blank sheet to the finished portrait. By default the GIF plays once and stays on the finished portrait. Tick **Loop the GIF** to have it hold the portrait for a moment (**Hold at the end**) and start again.

Frames are drawn at twice the GIF's width and then halved, which keeps the hairlines smooth. A drawing only gains ink, so each frame stores just the pixels that changed since the one before, which keeps the file small: at the default settings a 640 px GIF is 4 seconds long and under 1 MB. The GIF encoder, [gifenc](https://github.com/mattdesl/gifenc) 1.0.3 (MIT), loads from jsDelivr, so recording needs an internet connection. Everything else works offline. PNG downloads are always the finished drawing.

## Animated SVG

**Download SVG** and **Copy SVG** give an SVG that plays the same build-up, in the same order and timing as the page, once, and then stays on the finished portrait. The animation is CSS inside the file, so it plays wherever the SVG is shown, including in an `<img>` tag or a GitHub README, and it shows the finished drawing straight away for people who have reduced motion turned on. Each stroke is split where its width changes noticeably, and each piece draws itself in turn; at the default settings the file is about 700 KB. Untick **Animate the SVG** to get the still drawing instead (about 500 KB), for printing or editing.

## Photos

For best results, use a photo with a plain background, or remove the background first. A PNG with a transparent background gives the cleanest result, because the page uses its outline as the exact cutout. Without transparency, the page treats bright, smooth areas touching the edges of the photo as background. That works for a plain wall, not for sky, trees or buildings.

Square head-and-shoulders shots work best. Other shapes are cropped to the centre square.

## Files

| File | What it is |
| --- | --- |
| `index.html` | Page markup |
| `style.css` | Styles, using the same palette and font as `../style.css` |
| `flow-core.js` | The drawing engine (tone, noise, flow field, streamlines, build-up animation, still and animated SVG export). No DOM, so it also runs in Node. |
| `app.js` | Controls, photo input, the animation loop, downloads and GIF recording |
| `sample-photo.js` | The default sample image, a raytraced ringed planet, embedded as a data URI so the page works when opened from disk |
| `assets/sample-drawing.svg` | Animated SVG of the sample image drawing itself, made with this page at its default settings |

To change the default image, replace the data URI in `sample-photo.js`. Keep personal photos in `portrait/private/`: git ignores that folder, so they never get pushed.
