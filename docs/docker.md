# Run Canvas Notes in Docker

This runs Canvas Notes without installing anything else: on a Mac, a PC, a Raspberry Pi, a NAS or a server. You need Docker itself: [Docker Desktop](https://docs.docker.com/desktop/) on a Mac or on Windows, [Docker Engine](https://docs.docker.com/engine/install/) on Linux.

## Start it

1. Get Canvas Notes and go into its folder:

   ```sh
   git clone https://github.com/dok9612/canva_notes.git
   cd canva_notes
   ```

2. Start it. The first time takes a minute, because it has to be downloaded:

   ```sh
   docker compose up -d
   ```

3. Open <http://localhost:4747>.

Your notes are plain Markdown files in the folder `notes`, next to `compose.yaml`. They stay there whatever happens to the container. Only this computer can open the app.

Run these in the same folder:

| To | Run |
| --- | --- |
| stop it | `docker compose down` |
| start it again | `docker compose up -d` |
| see what it says | `docker compose logs app` |

Until you stop it, it also starts by itself together with Docker.

To open your notes on your phone, see [tailscale.md](tailscale.md).

## Update it

```sh
git pull
docker compose pull
docker compose up -d
```

If you changed the code yourself, or there is no ready-made image to download, build your own instead: `git pull`, then `docker compose up -d --build`.

## Change the settings

Copy the example, then edit the new file `.env`:

```sh
cp .env.example .env
```

| Setting | What it is |
| --- | --- |
| `NOTES_DIR` | The folder with your notes, for example `'/Users/me/Documents/Canvas Notes'` |
| `NOTES_PASSWORD` | The password the app asks for. Empty means none |
| `NOTES_PORT` | The port on your computer, if 4747 is taken |
| `PUID`, `PGID` | Linux only: the owner of the notes folder |
| `ALLOWED_HOSTS` | Other names you use to open the app, such as `nas.local` |

After every change, run `docker compose up -d` again.

If you already use Canvas Notes without Docker, you can point `NOTES_DIR` at the same folder. Run only one of the two at a time.

### Set a password

Put it in `.env` as `NOTES_PASSWORD='...'`. If you would rather not have it there in readable form, leave that empty and run this while the app is running. It saves the password scrambled, in the notes folder:

```sh
docker compose exec app node server.js --set-password
```

### Open it from other devices at home

1. Set a password.
2. In `compose.yaml`, find `ports:` and swap the two lines there, as the comment says.
3. Run `docker compose up -d`. On the other device, open `http://192.168.1.20:4747`, with your own computer's address in place of `192.168.1.20`.

The connection is not encrypted. That is fine at home, but not on a network you share with strangers, and never open this port on your router. On Linux, Docker also lets it through a firewall such as `ufw`. For a phone, [Tailscale](tailscale.md) is the better way: it is encrypted, and it works away from home too.

## Without compose

```sh
docker run -d --name canvas-notes --restart unless-stopped -p 127.0.0.1:4747:4747 -v canvas-notes:/notes ghcr.io/dok9612/canva_notes
```

Docker then keeps your notes in a volume of its own, called `canvas-notes`.

## If something goes wrong

`docker compose ps` shows whether the app is running. `docker compose logs app` shows what it has to say.

### Permission denied on the notes folder

This happens on Linux, when the folder belongs to another user than the app runs as (user 1000, unless you say otherwise). The log names both. Do one of these, then run `docker compose up -d`:

- Run the app as yourself. `id -u` and `id -g` show your numbers. Put them in `.env`:

  ```sh
  PUID=1001
  PGID=1001
  ```

- Or hand the folder to the app: `sudo chown -R 1000:1000 notes`

Some special cases:

- If Docker made the folder because it was not there yet, it belongs to root. Use the second way.
- If Docker runs without root (rootless Docker, or Podman), use `PUID=0` and `PGID=0`. In there, user 0 is you.
- If the owner is right and SELinux is on (Fedora, Red Hat), add the line `selinux: z` under `bind:` in `compose.yaml`.
- On a Mac, Docker must be allowed to use the folder: System Settings > Privacy & Security > Files and Folders.

### The port is taken

Docker says "port is already allocated" or "address already in use". Choose another one in `.env`, for example `NOTES_PORT=4748`, run `docker compose up -d` and open <http://localhost:4748>.

### "Forbidden host" (403)

You opened the app under a name it does not know, such as `http://nas.local:4747`. Add the name to `.env`, without the port: `ALLOWED_HOSTS=nas.local`. Then run `docker compose up -d`. This check keeps other websites from reaching your notes through your browser. Plain addresses such as `192.168.1.20` always work, and so does the `https://` address that Tailscale gives you.

### Changes made in another program do not show up

What you change in the app shows up on all your devices at once. What you change in another program, such as a text editor, may not, because Docker does not always tell the app about it. On Windows it usually does not. Reload the page to see it.
