# Weblox session helper

A small Edge/Chrome extension. It reads the `.ROBLOSECURITY` cookie from a signed-in roblox.com and
fills the Weblox mirror's cookie prompt. It works on the GitHub Pages shell and the four Worker
mirrors.

## Install

1. Download this repository (`Code` -> `Download ZIP`) and unpack it.
2. Edge: open `edge://extensions`, turn on **Developer mode**, press **Load unpacked**, and select the
   `extension` folder. Chrome: open `chrome://extensions`.
3. Sign in at https://www.roblox.com in a normal tab. Complete the CAPTCHA there.
4. Open the mirror. When the sign-in prompt appears, the extension fills the cookie field and presses
   **Use cookie**.

The extension has the `cookies` permission for `roblox.com` only. It sends the cookie to the mirror page
through an extension message; it makes no network requests of its own. The mirror's own code sends the
cookie to Roblox for the session check. Do not install a copy you do not trust; it can read your
session.
