# Open your notes on your phone

[Tailscale](https://tailscale.com) connects your own devices to each other over the internet, encrypted, as if they were all at home. With it, your iPhone, iPad or Android phone opens the Canvas Notes that runs on your computer, wherever you are. The notes stay on that computer, and nothing is put on the public internet. The free plan is enough.

There are two ways to set it up:

- **[Way 1](#way-1-tailscale-on-the-computer): Tailscale on the computer.** Best for most people. It works whether Canvas Notes runs in Docker or not.
- **[Way 2](#way-2-everything-in-docker): everything in Docker.** For a server or a NAS where you do not want to install Tailscale itself.

## Before you start

1. Make an account at <https://tailscale.com>, if you have none.
2. Open <https://console.tailscale.com/admin/dns>. MagicDNS has to be on there (in a new account it is).
3. On the same page, under HTTPS Certificates, press Enable HTTPS.

Certificates are listed publicly, so the name of your computer (not your notes) will then be visible to anyone who looks for it. If the name says too much, change it first on the [Machines page](https://console.tailscale.com/admin/machines).

## Way 1: Tailscale on the computer

1. Install Tailscale from <https://tailscale.com/download> on the computer with Canvas Notes, and sign in.
2. Start Canvas Notes.
3. In the folder of Canvas Notes, run:

   ```sh
   scripts/phone.sh
   ```

   It tells you what it will do, asks, and then shows the address and a QR code for your phone.

4. Go on with [On the phone](#on-the-phone).

It stays on, also after a restart of the computer. To see whether it is on, or to turn it off:

```sh
scripts/phone.sh status
scripts/phone.sh off
```

If Canvas Notes uses another port than 4747, say so: `scripts/phone.sh --port 4848`.

On Windows, or to do it by hand, these are the commands behind it:

```sh
tailscale serve --bg 4747
tailscale serve status
tailscale serve --https=443 off
```

## Way 2: everything in Docker

1. Get Canvas Notes as described in [docker.md](docker.md), and go into its folder.
2. Open <https://console.tailscale.com/admin/settings/keys>, press Generate auth key, leave everything as it is, press Generate key, and copy the key.
3. Run `cp .env.example .env`, and set these two lines in the new file `.env`:

   ```sh
   COMPOSE_FILE=compose.tailscale.yaml
   TS_AUTHKEY=tskey-auth-...
   ```

4. Start it, and ask for the address. It looks like `https://canvas-notes.tail1234.ts.net`:

   ```sh
   docker compose up -d
   docker compose exec tailscale tailscale serve status
   ```

5. On the [Machines page](https://console.tailscale.com/admin/machines), open the menu next to `canvas-notes` and choose Disable key expiry. Otherwise it has to sign in again after 180 days.
6. Go on with [On the phone](#on-the-phone).

The key works only once, so it can stay in the file. <http://localhost:4747> does not work with this setup: nothing is opened on the computer itself. Use the same address everywhere, on every device that has Tailscale.

## On the phone

1. Install Tailscale from the [App Store](https://apps.apple.com/app/tailscale/id1470499037) or [Google Play](https://play.google.com/store/apps/details?id=com.tailscale.ipn).
2. Open it, sign in to the same account, allow it to add a VPN, and switch it on.
3. Scan the QR code, or type the address. The first time can take a minute.
4. Keep it at hand:
   - iPhone and iPad: in Safari, tap Share, then Add to Home Screen.
   - Android: in Chrome, open the menu, then tap Add to Home screen.

It works as long as the computer is awake, and Tailscale is on at both ends.

## Who can open your notes

Everyone in your tailnet (that is what Tailscale calls your network) can open the address. If that is only you, you need no password.

If you invited other people, they can read, change and delete all your notes. With a password they only get a sign-in page. Set one like this, next to `server.js`:

```sh
node server.js --set-password
```

In Docker, put `NOTES_PASSWORD='...'` in `.env` and run `docker compose up -d`.

**Do not use `tailscale funnel`.** It looks like `tailscale serve`, but it opens the address to the whole internet. Canvas Notes turns such visitors away as long as it has no password. With a password, that password is all that stands between the internet and your notes.

## If something goes wrong

### The phone cannot reach the address

- Is Tailscale switched on, on the phone? Its app must also show your computer, as connected.
- Is the computer awake, and is Canvas Notes running? `scripts/phone.sh status` shows both ends.
- Is another VPN on? A phone can use only one at a time.
- On Android, try Private DNS set to Off, in the network settings of the phone.

### The certificate is not ready

The first visit can take a minute, or fail once, while Tailscale gets the certificate. Wait a minute and reload. If it keeps failing, HTTPS is not on: see [Before you start](#before-you-start). With way 2, run `docker compose restart` after you switched it on.

### The page says 502, or stays empty

Tailscale works, but Canvas Notes does not answer. Start it. If it runs on another port now, turn off the old address and turn on the new one:

```sh
scripts/phone.sh off --port 4747
scripts/phone.sh --port 4848
```

### "Forbidden host" (403)

Open the address exactly as `scripts/phone.sh status` shows it: it starts with `https://` and ends in `.ts.net`. If Canvas Notes was started with `--no-tailscale`, leave that out.

If the page asks for an up-to-date browser, update the phone: an iPhone or iPad needs iOS 16.4 or newer. With a password set, older ones work too.

To use a name of your own, start Canvas Notes with `--allow-host notes.example.com`, or in Docker put `ALLOWED_HOSTS=notes.example.com` in `.env`.

### Something else already uses the address

Give your notes another port. The address then ends in `:8443`:

```sh
scripts/phone.sh --https 8443
```

### Way 2 does not start, or stops working

`docker compose logs tailscale` shows why.

- **Invalid key:** it was used before, or it expired. Make a new one, put it in `.env` and run `docker compose up -d`.
- **There is no address, only "No serve config":** HTTPS is not on. See [Before you start](#before-you-start), then run `docker compose restart`.
- **It worked until you restarted the computer:** run `docker compose up -d` again. Docker before version 29 does not always start the two containers in the right order.
- **Permission denied on the notes folder:** see [docker.md](docker.md#permission-denied-on-the-notes-folder).
