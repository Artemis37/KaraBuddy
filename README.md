# KaraBuddy

Play a karaoke track in any key, at its original speed. Runs on your own computer.

## Start

Double-click `start.bat`. Your browser opens at http://localhost:3737. Keep the black window open while you sing.

## Use

1. Paste a YouTube link, or drop in an MP3 or MP4.
2. Click the key you want on the piano, use − and +, or press the big key name to choose from the whole list. The original key is in the middle, with a green mark.
3. Turn **Vocals** off for karaoke. This takes a little while the first time for each song, then is quick.
4. Save the result as MP3 or video.

**Sound diagram:** the button on the video switches between the video and a diagram of the sound. Click anywhere on the diagram to jump there. Songs without video always show it.

**Sound:** "Clear drums" suits most songs. Try "Smooth notes" for slow songs or big changes.

**Home page:** click the KaraBuddy logo to go back to it; the song pauses. Its piano plays a silent tune in one key after another, and you can play it yourself. If your computer or phone is set to show fewer animations, it stays still.

## On a phone

Choose a song to open it. Swipe left for the key, piano and other settings, and use **‹ Songs** to go back. Only the lyrics scroll up and down; they return to the current line 3 seconds after you stop scrolling. A long song list continues on the next screen to the right.

## Needs

Node.js 20+, FFmpeg (with Rubber Band) and yt-dlp, all available as commands. There are no packages to install.

If YouTube links stop working, update yt-dlp: `winget upgrade yt-dlp.yt-dlp`

Only download videos you have the right to; YouTube's terms generally don't allow downloading.

## Lyrics

Click a line to jump to it. The small button at the bottom left of the lyrics hides or shows them.

When you open a song, KaraBuddy looks up its lyrics on [lrclib.net](https://lrclib.net), a free community database, and shows them in time with the music. Only the song's name is sent.

Lyrics are usually timed for the studio recording. For live or TV versions, KaraBuddy listens for where the singer comes in and moves the lyrics to match. This also removes the vocals in the background. If the timing or the song is wrong, open the line that starts with "Lyrics:" to move them or search again.

The words belong to their writers: fine for singing along at home, but don't republish them.

## Internet access

KaraBuddy can be reached from anywhere through [Tailscale Funnel](https://tailscale.com/kb/1223/funnel), always behind a password.

1. On this computer, open KaraBuddy and set a password under **Internet password**.
2. Turn on: `tailscale funnel --bg 3738`
3. See the address: `tailscale funnel status`
4. Turn off: `tailscale funnel reset`

Always use port **3738**. Port 3737 is for this computer and has no password, so never share that one. Anyone with the password can add, change and delete songs. KaraBuddy and the computer must be running.

## Vocal removal

Uses [Demucs](https://github.com/adefossez/demucs) on your graphics card (or, slowly, the processor). To install or repair it, run `setup-vocals.bat`: it downloads a few GB from GitHub, PyTorch, PyPI and Hugging Face into the `vocal-tool` folder. After that it works offline. Delete `vocal-tool` to uninstall.

Demucs itself is MIT-licensed, but its authors say the licence of the trained model is unclear. Check that before selling or distributing anything built on it.

## Good to know

- Songs are kept in the `songs` folder. Delete them from the app to free space.
- Shifting can't turn major into minor. Changes of more than about 4 semitones sound less natural.
- Vocal removal is done by AI, so faint traces of the voice or backing singers can remain. A real instrumental is always cleaner.

## Development

`npm test` runs the tests. `server.js` starts the app; `lib/` holds the server, audio and key detection; `public/` holds the page.
