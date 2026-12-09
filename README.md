# Doctor Schedule Update

A small website for the Rajbalhat Cultural Circle (RCC) area that lists doctors, the chambers they sit at, and their days and times. Patients can search the list. Each chamber has an admin who can keep its doctors and schedules up to date.

## Features

**For patients**
- Browse all doctors without logging in.
- Filter by **Department**, **Doctor** (type to search), **Chamber**, **Day** and **Time** (Morning, Afternoon, Evening, On appointment).
- Chamber, day and time match the same time slot, so "Inja Pharmacy + Monday + Morning" finds only doctors who are at Inja Pharmacy on Monday morning.
- Each doctor card shows one panel per chamber with:
  - phone numbers as separate tap-to-call buttons (WhatsApp numbers labelled)
  - one row per day in week order, with that day's times, and today highlighted

**For chamber admins**
- Log in with the chamber name and password.
- See the doctors at their own chamber ("View All Doctors" shows everyone, read-only).
- **Add New Doctor**: name, department, chambers, and default days and times.
- **Edit Info**: change a doctor's name or department.
- **Edit Schedule**: add or remove days and times at their own chamber. A new time saves as soon as you click outside it, and Remove saves straight away.
- **Delete** a doctor.

**Automatic**
- Every Sunday at 23:55 each doctor's weekly schedule resets to their default schedule. If the server was off at that time, the reset runs when it next starts.

## Quick start

You need Python 3 and nothing else; no packages to install.

```bash
python3 server.py
```

Then open http://localhost:8000.

Opening `index.html` directly will not work: the page needs `server.py` to load and save the data.

## Admin logins

There is no sign-up. Admin logins are set on the computer running the server, one per chamber. The chamber name must match a chamber in `output.json` exactly.

```bash
# Set or change a chamber's password (you will be asked to type it twice, at least 8 characters)
python3 server.py --set-password "Modern, Jangipara"

# List chambers that have an admin login
python3 server.py --list-admins

# Remove a chamber's admin login
python3 server.py --remove-admin "Modern, Jangipara"
```

Changes take effect straight away; no restart needed. A new password logs that chamber out everywhere.

## Hosting on PythonAnywhere

The same `server.py` runs as a PythonAnywhere web app, so admins can log in and edit on the live site. The free plan is enough. You need a PythonAnywhere account; below, `USERNAME` is your PythonAnywhere username.

The live data lives in its own folder, `~/rcc-data`, outside the code folder. That way updating the code with `git pull` never touches the doctors' schedules or passwords. On first start, `~/rcc-data/output.json` is copied from the repo's `output.json`.

**1. Get the code.** Open **Consoles → Bash** and run:

```bash
git clone https://github.com/Pram01droid/Doctor-schedule-update.git ~/Doctor-schedule-update
echo 'export DATA_DIR=~/rcc-data' >> ~/.bashrc
source ~/.bashrc
```

**2. Create the web app.** Go to the **Web** tab, then **Add a new web app → Next → Manual configuration** (not Flask or Django), and pick the newest Python 3 version.

**3. Point it at `server.py`.** On the Web tab, click the **WSGI configuration file** link (`/var/www/USERNAME_pythonanywhere_com_wsgi.py`), delete everything in it, paste this, change `USERNAME`, and save:

```python
import os
import sys

os.environ["DATA_DIR"] = "/home/USERNAME/rcc-data"
sys.path.insert(0, "/home/USERNAME/Doctor-schedule-update")

from server import application
```

**4. Turn on HTTPS.** On the Web tab, under **Security**, switch on **Force HTTPS**, so passwords are never sent unencrypted.

**5. Start it.** Click the green **Reload** button and open `https://USERNAME.pythonanywhere.com`.

**6. Add admin logins.** In the Bash console:

```bash
cd ~/Doctor-schedule-update
python3 server.py --set-password "Modern, Jangipara"
```

Repeat for each chamber. No reload is needed.

### Looking after the live site

- **Update the code** after pushing changes to GitHub: in a Bash console run `cd ~/Doctor-schedule-update && git pull`, then click **Reload** on the Web tab.
- **Keep it running:** a free web app is switched off after a month unless you log in and click **Run until 1 month from today** on the Web tab (the Web tab shows the date). PythonAnywhere emails a reminder first.
- **Backups:** before the first change of each day, a copy of `output.json` is saved in `~/rcc-data/backups/` (the last 30 are kept). To undo a bad day, copy one of them over `~/rcc-data/output.json`.
- **Get the latest data onto your computer:** download `~/rcc-data/output.json` from the **Files** tab.
- **Errors:** the Web tab links to an **error log** and a **server log**.
- **Weekly reset** runs at Sunday 23:55 India time (set `TIMEZONE` to change it). On PythonAnywhere it runs with the first visit after that time, before anyone sees the list.

## How data is stored

`output.json` is the database. The page reads it, and `server.py` writes changes back to it.

```json
{
  "doctors": [
    {
      "id": 2,
      "name": "Dr. Prabhas Das",
      "department": "GYNOCOLOGIST",
      "chambers": ["Health Point Nursing Home (Prabir Hazra)", "Modern, Jangipara"],
      "weekavailability": [
        { "chamber": "Modern, Jangipara", "day": "Wednesday", "time": ["5 PM"] }
      ],
      "defaultavailability": [
        { "chamber": "Modern, Jangipara", "day": "Wednesday", "time": ["5 PM"] }
      ]
    }
  ],
  "chambers": [
    { "id": 2, "name": "Modern, Jangipara", "address": "", "phone": ["03212259444/7384898533/7074689860"] }
  ],
  "lastReset": "2026-12-09T15:32:30"
}
```

- `weekavailability` is this week's schedule; `defaultavailability` is what it resets to each Sunday.
- Every schedule entry names its `chamber`, so each chamber's times are kept apart.
- `note` (optional) is shown when a doctor has no fixed days, e.g. `"On appointment"`.
- `lastReset` records the last weekly reset.

The data was built from `DOCTORS_SPLIT.xlsx` and cleaned up (day typos, day ranges, chamber links, missing times).

## Security

- Passwords are stored only as salted PBKDF2 hashes in `admins.json`, which is listed in `.gitignore` and never committed.
- Logging in gives a session token (8 hours) that every save must send.
- The server checks each save: an admin can only add, edit or delete doctors at their own chamber, and only change their own chamber's times. A save from an out-of-date page is refused, and the page reloads the list.
- Only the site's files are served; `admins.json` and `server.py` cannot be downloaded.
- Logins are kept in `sessions.json` (only a hash of each token), so they survive a server restart.
- `python3 server.py` listens on this computer only (`127.0.0.1`). Online, it runs on PythonAnywhere behind HTTPS.

## Files

| File | What it is |
|---|---|
| `index.html` | Page layout and pop-ups |
| `styles.css` | Styles |
| `script.js` | Page logic: filters, cards, admin forms |
| `server.py` | Serves the site, handles login, saves `output.json`, runs the weekly reset. Runs locally or as a WSGI app on PythonAnywhere |
| `output.json` | The doctor and chamber data |
| `functionality.txt` | Feature list and current status |
| `merge_departments.py`, `Y_output.json` | One-off helper and data used earlier to fill in departments |

## Known gaps

- Some schedule entries have a day but no time, because the spreadsheet gave none. They show "Time not given" until an admin adds the time.
- No chamber has an address yet; it appears on the cards automatically once added to `output.json`.
