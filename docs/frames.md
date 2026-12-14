# Digital photo frames

Any device with a browser can be a frame. This page covers pairing, settings and
browser behaviour. For the overview see the [README](../README.md).


All that you do is open `http://<server-ip>/frame.html` in the device's browser and press **Request access** (Enter, Space or a TV remote's select key work too: the button is focused). The frame then shows a pairing code, and every admin with notifications enabled gets a push notification. Open Admin > Frames, check that the code matches the one on the frame, and approve the request. Merely opening the page asks for nothing and notifies nobody.

![Frame Setup](../web/assets/frame-setup.png)

When approving, you either create a new frame or attach the request to an existing one (for example to replace a TV and keep its settings), and specify
* A name and the collection to show
* A search criteria (see [Searching](search.md)), in the same search box as
  the main app: chips, quick filters, and the people and places of the chosen
  collection. Enter turns what you typed into chips; nothing is searched, the
  chips are the frame's query. Date filters such as "This week in past years"
  are relative, so the frame follows the calendar
* A display order
* A reset schedule (crontab format) - to auto-refresh the playlist for the frame
* Daily Pause range - to auto pause the frame during that time period

Below the settings, a preview follows the query and collection as you change
them: how many items match and a row of the first 30 (newest first).
The frame then starts by itself. Photos dissolve into each other and slowly zoom and drift while they are shown (not if the device asks for reduced motion). A paired frame is identified by a secret token kept in the browser (an HttpOnly cookie), not by its IP address. In Admin > Frames you can see whether each frame is online and, as a small square thumbnail at the right of its card captioned "Now showing" (with the photo's album and date in the details), the photo it is showing right now. It follows the frame as it moves on. A frame that is offline, not paired or waiting for its first photo shows a dark screen with an icon instead. You can also pause or resume it, edit it, or unpair it (the device goes back to its Request access screen and its settings are kept). Deleting a frame also unpairs it. An unpaired device asks again only when someone presses the button. A pause you set survives a server restart; one you set to end with the daily pause range is over if that range ended while the server was down. Removing a frame's daily pause range turns a pause that was to end with it into a pause that lasts until you resume the frame.

**Fullscreen and installing as an app:** over HTTPS you can install the frame page as its own app (for example "Add to Home screen" or "Install" in Chrome on Android). The installed app opens fullscreen with no interaction. In a plain browser tab, a click, or an Enter or Space key press (a TV remote's select button counts), switches to fullscreen; leave it with Esc or Back, and the next click brings it back, so to stay out of fullscreen do not click the page. In fullscreen the mouse pointer hides after a few idle seconds. iPhone Safari has no page fullscreen, so install it from the Share menu there instead. Use a device that has only the frame installed: where the main app is already installed, Chrome on Android sees the frame page as inside the main app (its scope covers the whole site) and says the app is already installed. If one device needs both, serve the frame from a separate hostname (for example `frame.example.com` pointing at the same server), which makes it a separate site.

**Updates:** a frame reloads itself when there is a new version. It notices a server restart (every release restarts the server) and, over HTTPS, a new service worker, then reloads when the current photo's time is up, so a photo is never cut short and a video plays to its end. In a plain browser tab a reload leaves fullscreen, so one click is needed to go back. After an automatic reload the frame shows a short "Frame reloaded (reason, app version)" notice at the bottom of the screen, and every load logs the app version to the browser console. The version comes from the service worker, or, on plain HTTP where there is none, from the server.

**Keeping the screen on:** the frame page asks the browser to keep the screen awake while it is showing photos. Browsers only allow this on a secure origin (HTTPS or `localhost`). Over plain `http://<server-ip>` the request is silently ignored, so a phone or tablet may turn its screen off after its normal timeout. Either serve the app over HTTPS, or raise or disable the device's own screen timeout.

**Kiosks (a Raspberry Pi or similar):** pair once while a keyboard or mouse is attached, for example when you test the URL after setting it up, and then disconnect it. The token is kept in the browser's cookies, so the frame comes back by itself after a reboot, as long as the browser profile keeps cookies. A throwaway profile (incognito, a profile on a RAM disk, "clear data on exit") loses the token on every boot and shows the button each time, so use a normal profile. A keyboard or mouse is needed again only if the cookies are cleared or you unpair or delete the frame and want it paired again.

Frames paired before this change (identified by IP) keep their settings but show as "Not paired": open `/frame.html` on each device, press Request access, and attach its request to the existing frame.

Traditional frames are static and manual. This is dynamic, automated, and server-controlled.
