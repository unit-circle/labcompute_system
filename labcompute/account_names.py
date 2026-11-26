"""Account naming rules shared by the portal and the pre-venv installer."""
import re
import sys


ACCOUNT_ID = re.compile(r"[a-z][a-z0-9_-]{1,31}\Z")
DEVICE_NAME = re.compile(r"(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$", re.I)


def valid_account_name(name: str) -> bool:
    return bool(ACCOUNT_ID.fullmatch(name) and not DEVICE_NAME.fullmatch(name))


if __name__ == "__main__":
    if len(sys.argv) != 2 or not valid_account_name(sys.argv[1]):
        sys.exit("Invalid account name. Use 2–32 lowercase letters, digits, underscores or hyphens, "
                 "start with a letter, and avoid reserved device names.")
