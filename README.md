# PixiBunny! A simple collaborative pixel drawing server

https://pixibunny.com/

A super simple collaborative pixel drawing server, consisting of a single `server.js` and `index.html`. That’s it. It's less than a megabyte in size!

It will create a `data` folder to keep track of all the pixels and pixel history.

It generates a daily heatmap and screenshot. The images are indexed PNG, 16 colors for the heatmap, and 256 colors for the normalmap. This leads to a massive reduction in storage usage, compared to full 16 million color images. Easy to turn off in `server.js`. The images can be found at:

- `[yourURL].com/maps/normalmap-YYYY-MM-DD.png`
- `[yourURL].com/maps/heatmap-YYYY-MM-DD.png`

![Heatmap preview](./heatmap.webp)

## Changing variables

Changing canvas size or pixel cooldown in `server.js` is also easy. Just open the file in any text editor and change the constants `HEIGHT`, `WIDTH`, `COOLDOWN_MS`, and `MAPS_ENABLED`. Cooldown is how quickly someone can draw a new pixel.

This allows you to increase the size of the map as it fills up. The current drawing will be relocated to the upper right corner. Restart the server.

## Install instructions

1. Install Node.js.
   
   If you don't already have it, go to [nodejs.org](https://nodejs.org/) and install the LTS version.
   
   After it is installed, open a terminal and check that it works:

```bash
node -v
npm -v
```

2. Open a terminal in the folder where you want the project.
3. Clone the repository:

```bash
git clone https://github.com/Snowpire/PixiBunny.git
```

4. Enter the project folder:

```bash
cd PixiBunny
```

5. Install the dependencies:

```bash
npm install
```

6. Start the server:

```bash
npm start
```

go to http://localhost:3000/

Optional development mode:

```bash
npm run dev
```
