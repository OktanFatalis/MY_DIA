#!/usr/bin/env python3
"""Ключ диска MY_DIA из связки ключей системы (GNOME Keyring).
  disk-key.py         — напечатать ключ (так его берёт нода; запишите его на случай потери связки);
  disk-key.py create  — создать случайный ключ, если его ещё нет, и напечатать."""
import secrets, sys
import gi

gi.require_version("Secret", "1")
from gi.repository import Secret  # noqa: E402

SCHEMA = Secret.Schema.new("ru.mydia.disk", Secret.SchemaFlags.NONE, {"app": Secret.SchemaAttributeType.STRING})
ATTRS = {"app": "mydia"}

key = Secret.password_lookup_sync(SCHEMA, ATTRS, None)
if not key and sys.argv[1:] == ["create"]:
    key = secrets.token_urlsafe(32)
    Secret.password_store_sync(SCHEMA, ATTRS, Secret.COLLECTION_DEFAULT, "MY_DIA: ключ диска", key, None)
if not key:
    sys.exit("ключа MY_DIA в связке ключей нет")
print(key)
