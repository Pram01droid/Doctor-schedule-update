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

Restart the server after changing logins.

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
- The server listens on this computer only (`127.0.0.1`). To put it online, run it behind HTTPS.

## Files

| File | What it is |
|---|---|
| `index.html` | Page layout and pop-ups |
| `styles.css` | Styles |
| `script.js` | Page logic: filters, cards, admin forms |
| `server.py` | Serves the site, handles login, saves `output.json`, runs the weekly reset |
| `output.json` | The doctor and chamber data |
| `functionality.txt` | Feature list and current status |
| `merge_departments.py`, `Y_output.json` | One-off helper and data used earlier to fill in departments |

## Known gaps

- Some schedule entries have a day but no time, because the spreadsheet gave none. They show "Time not given" until an admin adds the time.
- No chamber has an address yet; it appears on the cards automatically once added to `output.json`.
