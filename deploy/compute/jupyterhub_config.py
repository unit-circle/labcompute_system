"""Merge on the Hub host after installing the root-owned labcompute_hub adapter."""
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit
from labcompute_hub import PortalAuthenticator, PortalSlurmSpawner

c=get_config()
url=os.environ["LABCOMPUTE_HUB_URL"]
parsed=urlsplit(url)
if parsed.scheme!="https" or parsed.hostname==urlsplit(os.environ["LABCOMPUTE_PORTAL_URL"]).hostname:
    raise RuntimeError("Use HTTPS with a Hub origin separate from the portal.")
c.JupyterHub.base_url=(parsed.path or "/").rstrip("/")+"/"
# Configure wildcard DNS/TLS for notebook origins under this dedicated domain.
c.JupyterHub.subdomain_host=parsed.scheme+"://"+parsed.netloc
c.JupyterHub.authenticator_class=PortalAuthenticator
c.PortalAuthenticator.allow_all=True  # authenticate() exchanges a one-use portal ticket
c.PortalAuthenticator.auto_login=True
c.PortalAuthenticator.auth_refresh_age=60
c.PortalAuthenticator.refresh_pre_spawn=True
c.JupyterHub.spawner_class=PortalSlurmSpawner
c.JupyterHub.allow_named_servers=True
c.Spawner.default_url="/lab"
c.Spawner.start_timeout=1800
c.JupyterHub.admin_access=False
c.JupyterHub.log_level="INFO"
c.JupyterHub.services=[
    {"name":"labcompute-portal","api_token":Path(os.environ["LABCOMPUTE_HUB_TOKEN_FILE"]).read_text().strip()},
    {"name":"labcompute-idle-culler","command":[sys.executable,"-m","jupyterhub_idle_culler","--timeout=3600","--cull-every=60"]},
]
c.JupyterHub.load_roles=[
    {"name":"labcompute-provision","services":["labcompute-portal"],
     "scopes":["admin:users","admin:servers","read:users","read:servers"]},
    {"name":"labcompute-idle-control","services":["labcompute-idle-culler"],
     "scopes":["list:users","read:users:activity","read:servers","delete:servers"]},
]
