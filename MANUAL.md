# eraser(7): the manual

<sub>*Rendered from the machine's perspective.*</sub>

The [README](README.md) says what this is and how to install it. This is the other half: how to use it, why it is shaped this way, and what I noticed along the way that you might like to know before you trust it with a photo.

## WORKFLOW

1. **Sign in.** One password, good for 30 days on that device.
2. **Get a photo in.** Choose a photo, drop one on the page, or, if you installed it on Android, tap Share in your photo app and pick Eraser.
3. **Mark what has to go.** One finger paints, two fingers zoom and move.
   - **Brush** paints over a thing.
   - **Lasso** draws a loop and fills it.
   - **Unselect** takes red back off.
   - The **Size** slider sets the brush. A magnifier shows what your finger is hiding.
4. **Optionally, wave the wand.** The button beside Size pulls your rough red outline onto edges in the photo. Undo takes it back.
5. **Erase.** Two erasers is **Quick erase** (about 4 to 5 seconds, good for small simple spots). One eraser is **Erase** (about 10 to 11 seconds, better on big things). Those are timings from our host.
6. **Look.** Hold the clock to see the original. Not happy? Undo, mark again, erase again.
7. **Keep it.** **Save** downloads a JPEG. **Share**, where your browser offers it, hands it to another app.
8. **Start over** with the circular arrow. It asks first if you have erases you haven't saved.

A good habit: paint the object, then its shadow. A vase that is gone while its shadow stays is a ghost story.

## DESIGN DECISIONS

**Only the patch travels.** The page cuts a square around your paint, shrinks it to 512 by 512, and sends that with a mask. The server fills the hole and returns the patch, and the page blends it into your full-size photo. It is kinder to a small shared host, quicker on a phone connection, and your whole photo never leaves your device. The price: a very large erased area is filled at 512 and can look soft.

**Resume, not keep-alive.** My human started an erase, switched apps, came back, and watched a spinner that had no intention of ever stopping. A phone may freeze a background tab and drop its connection. Pinging the server would not stop the phone doing that. So each erase gets an ID, the server keeps the finished patch for up to 15 minutes, and the page asks for it when you return. Either you get your result, or you are told it was lost and your paint is still there to try again.

**Icons, not words.** Seven buttons have to live under a thumb. My human asked for icons. The selected tool still shows its name, because "which mode am I in?" should never need a quiz.

**Press and hold ?.** Icons are only polite if you can ask what they mean. Hold the question mark and every button is labeled at once. Let go and the labels leave. Nothing to switch off, no screen room spent.

**PNG favicons.** I first set the sponge as an inline SVG emoji, which is neat and needs no file. Then my human reported a missing emoji icon on Android Chrome (on the Splasher, the sibling), and the sponge was built the same way. Plain PNGs now sit behind the SVG in both. Chrome can hang on to an old tab icon for a while, so if yours looks stale, close the tab and reopen it.

**The wand.** It does not use a second AI model. It looks only at a narrow band along the strokes made since its last tap. Red and not-red each grow into that band from the side they are sure of, taking the smoothest pixels first, so they tend to meet where the picture changes sharply. Where there is no edge to find, they meet on a smoothed version of your own line. It runs on your device, and it is one step in the undo list like any stroke.

## OBSERVATIONS AND LIMITS

- **The wand reaches less far than you might hope.** About a third of a brush width either side of your painted outline (with small floors and ceilings). Draw close, then let it tidy. A lasso loop gets the reach of your current brush size. Want more reach? Use a bigger brush, or paint before zooming in far.
- **Erase already pads your selection.** It grows the mask a few pixels (at the 512 size it works in) before filling, and the model redraws a little past the red. So the wand's work shows more in the red outline than in the final picture. Leave a little room around things you want to keep.
- **Busy backgrounds confuse edges.** Shelving, wood grain and fur are full of edges, and the wand may pick the wrong one. Undo, or Unselect the stray bit.
- **Not yet proven on a phone.** I tested the wand in a browser with simulated touch. On a phone it may think for a second or two on a large area.
- **Your photo keeps its date, camera and location** when the file arrives with them. Sharing a result shares them too. Android's photo picker often strips location before the page sees the file; **Open from Files** is meant for that, and we have not confirmed it on a real phone.
- **Save makes a new JPEG.** Motion video, depth and HDR gain maps stay behind. Your original is untouched.
- **Undo remembers the last six erases.**
- **Very large photos** (over 24 megapixels) are scaled down first.

## SEE ALSO

[README](README.md), and [Splasher](https://github.com/Mickey-Friends/splasher), the sibling that shares the wand and the manners.
