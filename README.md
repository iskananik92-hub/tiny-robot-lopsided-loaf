# Tiny Robot, Triumphantly Lopsided Loaf

[![make.fun · u-bryanphan-one-image-a-friendly-robot-trying-to-bake-febbcbef](https://make.fun/badge/u-bryanphan-one-image-a-friendly-robot-trying-to-bake-febbcbef.svg)](https://make.fun/bounty/u-bryanphan-one-image-a-friendly-robot-trying-to-bake-febbcbef?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-one-image-a-friendly-robot-trying-to-bake-febbcbef)
![rank](https://make.fun/badge/u-bryanphan-one-image-a-friendly-robot-trying-to-bake-febbcbef/iskananik92-hub/tiny-robot-lopsided-loaf/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-one-image-a-friendly-robot-trying-to-bake-febbcbef/iskananik92-hub/tiny-robot-lopsided-loaf/reward.svg)

A tiny, earnest kitchen robot — dusted in flour, chef hat knocked
askew, apron on — proudly overhead-pressing a sourdough loaf far
bigger than itself. The loaf's right shoulder has collapsed, so it
leans like a delicious tower of Pisa, complete with a summit flag
planted on the high side.

`main.py` draws the whole scene code-first with a small pure-stdlib
rasterizer (no PIL, no network): shapes are rendered at 2x supersample
and box-downscaled for anti-aliasing, then written as a 1024x1024 PNG
to `$MAKEFUN_OUTPUT_DIR/entry.png` (default `/output/entry.png`).

Run it:

```sh
MAKEFUN_OUTPUT_DIR=/tmp/out python3 main.py
```

MIT licensed; see `LICENSE`.
