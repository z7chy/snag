# Setting up snag on your own server

A checklist for when the hardware is ready. About 30 minutes, most of it the OS install.

## What the machine needs

- 2+ CPU cores, 2 GB+ RAM (4 GB if friends will grab 4k), 20 GB+ free disk
- Wired internet if possible
- Any 64-bit PC, mini PC or Raspberry Pi 4/5 works

## 1. Install the operating system

1. Download **Ubuntu Server 24.04 LTS** (ubuntu.com/download/server; for a Raspberry Pi use Raspberry Pi Imager).
2. Write it to a USB stick with [balenaEtcher](https://etcher.balena.io/) or Rufus, boot from it, install.
3. During the install:
   - pick a username and password you'll remember
   - tick **Install OpenSSH server**, so you can manage it from your own computer
   - skip the "featured snaps" list
4. Optional, but recommended: in the BIOS, turn on **Restore on AC power loss → Power On**,
   so the server comes back on by itself after a power cut.

## 2. Log in

On the server itself, or from your computer: `ssh yourname@SERVER-IP`. The installer shows the
IP; your router's device list shows it too.

## 3. Install snag (one command)

```bash
curl -fsSL https://raw.githubusercontent.com/z7chy/snag/main/install.sh | sudo bash
```

It asks two things:

- **password** — what your friends type to use it (press Enter to have one generated)
- **tunnel token** — press Enter for a free temporary link, or paste a Cloudflare token for a
  permanent one (see "Permanent link" in the README; you can switch later)

At the end it prints **the link and the password to share**. That's it.

## What's automatic

- starts on boot and restarts itself if it crashes
- every night around 4:20am: pulls the newest snag and yt-dlp (sites break old versions often)
- deletes downloaded files from the server after 15 minutes

## Day to day

| command | what it does |
|---|---|
| `snag link` | show the link to share (the free one changes after restarts) |
| `snag status` | is it running? |
| `snag password NEWPASS` | change the password |
| `snag update` | update right now |
| `snag logs` | watch what's happening (Ctrl+C to stop) |
| `snag uninstall` | remove everything |

Settings live in `/opt/snag/.env`. To add YouTube/Instagram cookies, put `cookies.txt` in
`/opt/snag/`, uncomment the two `SNAG_COOKIES_*` lines in `.env`, then `snag restart`.
