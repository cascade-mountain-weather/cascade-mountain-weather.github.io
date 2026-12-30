"""Open a GitHub issue when a scheduled job keeps failing, and close it when the job works again.

Run by .github/workflows/job_alerts.yml. A job counts as broken when its last two finished runs were not successful, or when
its last run failed and nothing has run for 20 hours (daily and weekly jobs). One issue per job, labeled job-failing.
Needs the gh command and GH_TOKEN. `--dry-run` only prints.
"""
import json
import subprocess
import sys
from datetime import datetime, timezone

DRY = "--dry-run" in sys.argv
SKIP = {"Job Alerts", "pages-build-deployment", "pages build and deployment"}


def gh(*args):
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True, encoding="utf-8").stdout


def broken(runs, now):
    """runs: newest first, finished only."""
    if not runs or runs[0]["conclusion"] in ("success", "skipped", "neutral"):
        return False
    if len(runs) > 1 and runs[1]["conclusion"] not in ("success", "skipped", "neutral"):
        return True
    age = (now - datetime.fromisoformat(runs[0]["createdAt"].replace("Z", "+00:00"))).total_seconds() / 3600
    return runs[0]["conclusion"] != "cancelled" and age > 20


def main():
    now = datetime.now(timezone.utc)
    issues = {i["title"]: i["number"] for i in json.loads(gh("issue", "list", "--label", "job-failing", "--state", "open", "--limit", "100", "--json", "number,title"))}
    for w in json.loads(gh("workflow", "list", "--limit", "100", "--json", "id,name")):
        if w["name"] in SKIP:
            continue
        runs = json.loads(gh("run", "list", "--workflow", str(w["id"]), "--branch", "main", "--limit", "8", "--json", "conclusion,createdAt,status,url"))
        runs = [r for r in runs if r["status"] == "completed"]
        title, bad = f"Job failing: {w['name']}", broken(runs, now)
        print("BROKEN" if bad else "ok    ", w["name"])
        if DRY or not runs:
            continue
        if bad and title not in issues:
            good = next((r["createdAt"] for r in runs if r["conclusion"] == "success"), "more than 8 runs ago")
            gh("issue", "create", "--label", "job-failing", "--title", title,
               "--body", f"The last run ended as **{runs[0]['conclusion']}**: {runs[0]['url']}\n\nLast success: {good}. The pages that use its data may be out of date. This issue closes by itself when the job works again.")
        elif not bad and title in issues and runs[0]["conclusion"] == "success":
            gh("issue", "close", str(issues[title]), "--comment", f"Working again: {runs[0]['url']}")


if __name__ == "__main__":
    main()
