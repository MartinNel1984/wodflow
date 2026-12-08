# Live event checklist (Wodflow / Rumble)

Run this before every live event. Keep it short; add a line whenever an event teaches us something.
Hosting: app = Optimus CT114 (`wodflow.service`, workers via cluster.js: 2 between events, 4 for events), DB = CT106, tunnel `wodflow-web` (2 connectors).

## 1 week before
- [ ] EVENT MODE ON: set `WEB_WORKERS=4` in CT114 `/opt/wodflow/.env.production`, `systemctl restart wodflow`, check 4 `next-server` processes. Do this before the load rehearsal.
- [ ] Look at `/var/log/wodflow-mem.log` on CT114 (`ssh optimus 'pct exec 114 -- tail -50 /var/log/wodflow-mem.log'`). Memory should be flat or a sawtooth, never climbing for days.
- [ ] Optimus host: updates and reboot done and settled (never reboot within 3 days of the event). Host RAM available > 30 GB.
- [ ] Backups ran last night (Wodflow DB backup, offsite copy). Do one restore check if the last drill is over a month old.
- [ ] Tunnel failover still works: both `wodflow-web` connectors up.
- [ ] Decide the fallback plan if Optimus fails on the day (see migration note "fallback decision").
- [ ] Judge devices: offline scoring tested (scores queue and sync).
- [ ] Load rehearsal with the seed scripts (`scripts/seed-rehearsal-*.mts`), then clean up (`cleanup-rehearsal-20.mts`).

## 2 days before: freeze
- [ ] NO deploys, NO restarts, NO host work, NO config changes from now until the event ends.
- [ ] Switch off the Sunday 04:00 auto restart if the event is that weekend: remove `/etc/cron.d/wodflow-weekly-restart` on CT114 (put it back after).
- [ ] Do one fresh restart of Wodflow the evening before (quiet time) so workers start clean on event day. Check wodflow.co.za and rumbleinrandburg.co.za return 200.
- [ ] Uptime Kuma monitors for Wodflow and Rumble are green; WhatsApp alert works.
- [ ] Phone/laptop hotspot ready at the venue.

## Event day
- [ ] Morning: both sites 200, CT114 memory low (a few hundred MB), CT106 healthy.
- [ ] Watch memory during peaks (workers are capped at 768 MB each; if a worker restarts, it's in the journal: `journalctl -u wodflow`).
- [ ] If something breaks: do not fix live unless scoring is blocked. Note it and fix after.

## After
- [ ] EVENT MODE OFF: set `WEB_WORKERS=2`, restart wodflow.
- [ ] Remove the freeze, restore the Sunday restart, restore any switched-off items.
- [ ] Write down what went wrong or was slow, and add it to this list.

## Known settings (change here if you change them live)
- `WEB_WORKERS=2` (non-event mode since 2026-12-08). Event mode = 4. Deploys keep this setting.
- CT114: 12 GB RAM, 4 cores. Node heap cap `--max-old-space-size=768` per worker (`/etc/systemd/system/wodflow.service.d/memory.conf`). Consider 1536 if workers ever hit the cap under real load.
- Weekly restart Sunday 04:00 (`/etc/cron.d/wodflow-weekly-restart`).
