# Dice Roll

3D dice roller PWA: D4, D6, D8, D10, D12, D20 and D% (00–90).

**Live:** https://all-you-need-is-laugh.github.io/dice-roll/

- For D4–D20, use **− / +** to throw up to 6 dice of that type at once (the result is their sum).
- For **D%**, tap **Adv +** or **− Dis** to add advantage or disadvantage layers: each layer throws one more tens die,
  and the result keeps the highest (advantage) or lowest (disadvantage) tens + ones. Tap the label to reset.
- Tap **Roll** (or the die, or press Space) to roll.
- On a phone, shake it: the die tumbles while you shake and settles when you stop.
- 📦 switches the rolling style: dice lying in a box (shaking moves the box, the dice roll on and stop by themselves;
  Roll gives the box a few strong knocks) or the default throw (dice are held in the air, then thrown).
  On iPhone, tap **Enable shake** first to allow motion access.
- Installable and works offline.

Plain static site (Three.js vendored in `vendor/`), no build step. Serve the folder with any static server.
`?die=d12` preselects a die.
