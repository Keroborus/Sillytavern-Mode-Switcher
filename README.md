# Mode Switcher for SillyTavern

Switch your whole setup with one click.

A **mode** is a saved bundle of:

- a **connection profile**
- a **preset**
- which **extensions** should be on or off

Make a mode for each way you play, such as "Serious RP", "Silly RP" or "Spicy RP". Picking one from the list applies all of it at once.

## Features

- **One-click switching** from the wand menu, a Yggdrasil rail button or a slash command.
- **Mode cards** in the Extensions panel. Each card shows the mode's profile and preset and what applying it would change from your current setup.
- **A full editor** with an icon picker, profile and preset dropdowns, and On / – / Off toggles for every extension.
- **"Use my current setup"** fills a mode in from whatever you're running right now.
- **Shows you what will happen** before you apply: the editor, cards and list say whether a mode switches the profile or preset, how many extensions it turns on or off, and whether the page will reload.
- **Only reloads when it has to.** Modes that change just the profile or preset apply instantly.

## Installation

1. In SillyTavern, open **Extensions** → **Install extension**.
2. Paste this repository's URL:
   ```
   https://github.com/YOUR-USERNAME/SillyTavern-ModeSwitcher
   ```
3. Click **Install**, then reload SillyTavern.

Built and tested on SillyTavern **1.19.0**. It needs the built-in **Connection Profiles** extension switched on to change profiles.

## Creating a mode

1. Open **Extensions** and expand **Mode Switcher**.
2. Click **New mode**.
3. Give it a name and pick an icon.
4. Choose a **connection profile** and a **preset**. Leave either on "Don't change" if this mode shouldn't touch it.
5. Under **Extensions**, choose **All** and set each extension you care about to **On** or **Off**. Anything left on **–** is left as it is.
6. Click **Save**, or **Save and apply** to switch to it straight away.

> **Tip:** Set SillyTavern up exactly how you want it first, then create a mode and click **Use my current setup**. That fills in the profile, the preset and every extension's current on/off state in one go.

## Switching modes

| Where | How |
|---|---|
| Wand menu | Click the magic wand, then **Switch mode**, then pick a mode. |
| Yggdrasil rail | Add a rail button that opens the wand menu entry **Switch mode**. Clicking it opens the list right beside the button. |
| Extensions panel | Click **Apply** on a mode's card. |
| Slash commands | `/mode Spicy RP` applies a mode by name. |

In the list, ✓ marks the active mode and ↻ marks modes that will reload the page. **Manage modes** at the bottom takes you to the mode cards. The list also works with the keyboard: arrow keys, Enter and Esc.

### Slash commands

| Command | What it does |
|---|---|
| `/mode <name>` | Applies the mode with that name. |
| `/mode` | Returns the name of the active mode. |
| `/mode-list` | Returns a JSON list of all mode names. |
| `/mode-menu` | Opens the list of modes, handy for a Quick Reply button. |

## How applying works

When you apply a mode, it does these steps in order:

1. Switches to the mode's **connection profile**.
2. Selects the mode's **preset**. This comes after the profile, so it overrides any preset saved in the profile.
3. Turns **extensions** on or off, saves once, and **reloads the page**.

SillyTavern only loads extensions when the page starts, so turning one on or off needs a reload. Mode Switcher saves your settings once and reloads straight away, and a message after the reload confirms the mode was applied. Modes that don't change any extension skip the reload entirely.

Mode Switcher won't let a mode turn off itself or **Connection Profiles**, since it needs both to switch.

## FAQ

**A mode says a profile or preset is "(missing)".**
It was renamed or deleted after you saved the mode. Open the mode with **Edit** and pick it again.

**Switching takes a few seconds.**
That's almost always the page reload, which takes as long as SillyTavern's normal startup. Modes that only change the profile and preset don't reload.

**My Yggdrasil rail button stopped working after an update.**
Point it at the wand menu entry **Switch mode**. That label never changes, so the button keeps working whichever mode is active.

**Where are my modes stored?**
In SillyTavern's settings, under `extension_settings.modeSwitcher`. They're backed up along with the rest of your settings.
