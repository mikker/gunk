// Base UI (the menus, popover and dialog) is written for React, which runs a
// component's effects as soon as a commit from a click or key press is done.
// Preact runs them after the next paint. Base UI registers its focus-out and
// outside-press listeners in effects, so in that gap they still see the page
// from before a popup opened: a fast key press after opening one (Enter, then
// focus moving into it) read as focus leaving it, and closed it at once. Run
// effects in a microtask after the commit instead, as React does for input.
// Imported for its side effect by every module that uses Base UI.

import { options } from "preact";

options.requestAnimationFrame = (flush) => queueMicrotask(flush);
