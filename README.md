# Rickshaw Rush

A first-person 3D arcade game. Take the handlebars of a cycle rickshaw, dodge the Dhaka traffic, jump the barricades and collect marigolds.

## Play

Open `index.html` in a browser. There is nothing to install or build.

| Action | Keyboard | Touch or mouse |
| --- | --- | --- |
| Change lane | Left and Right, or A and D | Swipe sideways, or tap the left or right third |
| Jump | Space, Up, W or Enter | Swipe up, or tap the middle |
| Second hop | Jump again in the air | Swipe up or tap the middle again |
| Pause | P or Esc | Pause button |
| Mute | M | Sound button |

You score 1 point per metre and 10 per marigold. Your best score is saved in the browser.

## Files

- `index.html`, `style.css`: page, score display and panels
- `app.js`: rules, controls and sound. Difficulty settings are at the top
- `street.js`: the 3D street, traffic, sky and handlebars. Stops and their colours are in `STOPS`
- `img/`: original artwork
- `assets.js`: the artwork packed for 3D use, generated from `img/`
- `vendor/three.min.js`: the [three.js](https://threejs.org) 3D library, r188, MIT licence

After changing an image, run `node tools/build-assets.mjs` to update `assets.js`. Browsers do not allow separate image files as 3D textures when a page is opened from disk, which is why they are packed.

## Before publishing

The skyline image is a watermarked stock preview. Replace it with a licensed copy before sharing the game publicly.
