# Hwang Choon — animation drawings

The transparent source sheets in `sources/` were made with the built-in image
generator using `rest-full.png` as the character reference. The prompts requested
an eight-pose side-view walk with alternating foot contacts, nine planted
head/gaze directions, and a twelve-pose standing-to-seated-to-standing action.
The original three Tenor GIFs remain unchanged alongside this directory.

Run `python scripts/build-hwang-sprites.py` with Pillow to extract the lossless
WebP frames and regenerate `poses.png`. All frames are 200 × 200 with floor
baseline y=194. The player uses the following order.

* Walk: 00–07, repeating while moving; mirror on the return journey.
* Look: neutral 00; grid [[01,02,03],[04,00,05],[06,07,08]].
* Sit: 00–06 descent, 07 seated hold, 08–11 rise.

The 8787 preview injects `scripts/dot-hwang-preview.js` only into the local
Synthèse page. Its transport uses fictional in-memory messages. The real
validation action remains unavailable until an authorized server endpoint
confirms it; preview validation never calls the CRM API.
