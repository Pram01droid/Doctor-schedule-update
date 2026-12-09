import json
import re

def norm(name):
    return re.sub(r'[^a-z]', '', name.lower())

with open("X_output.json", "r", encoding="utf-8") as f:
    X = json.load(f)

with open("Y_output.json", "r", encoding="utf-8") as f:
    Y = json.load(f)

y_map = {norm(d["name"]): d["department"] for d in Y["doctors"]}

for d in X["doctors"]:
    key = norm(d["name"])
    if d["department"] == "" and key in y_map:
        d["department"] = y_map[key]

with open("output.json", "w", encoding="utf-8") as f:
    json.dump(X, f, indent=2)

print("Done. output.json created.")
