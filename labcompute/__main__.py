"""Local CLI for first owner setup and serving the production UI."""
import argparse
import getpass
import os
from pathlib import Path


def main():
    parser=argparse.ArgumentParser(prog='python -m labcompute')
    parser.add_argument('--data',default=os.getenv('LABCOMPUTE_ROOT'),help='Private absolute directory outside the checkout')
    sub=parser.add_subparsers(dest='action',required=True)
    owner=sub.add_parser('owner',help='Create the unique first owner interactively')
    owner.add_argument('username')
    bind=sub.add_parser('bind-personal-owner',help='Offline: bind a verified personal directory to the current owner')
    bind.add_argument('username')
    serve=sub.add_parser('serve',help='Run the web service on loopback behind your HTTPS reverse proxy')
    serve.add_argument('--port',default=18747,type=int)
    serve.add_argument('--local-setup',action='store_true',help='Allow first owner setup from this computer in development')
    args=parser.parse_args()
    if not args.data or not Path(args.data).is_absolute():
        parser.error('supply --data or LABCOMPUTE_ROOT with an absolute path')
    if args.action=='bind-personal-owner':
        from .backup import BackupError
        from .core import Core, CoreError
        try:
            Core.bind_personal_owner(Path(args.data).resolve(),args.username)
        except (BackupError,CoreError) as exc:
            parser.error(str(exc))
        print('Personal directory bound to the current owner. Files and services were not changed.')
        return
    from .server import create_app
    app=create_app(args.data,local_setup=getattr(args,'local_setup',False))
    if args.action=='owner':
        password=getpass.getpass('New owner password: ')
        if password!=getpass.getpass('Confirm password: '):
            parser.error('passwords do not match')
        from .backup import workspace_lock
        with workspace_lock(app.state.core.root):
            app.state.core.bootstrap_owner(args.username,password)
        print('Owner created.')
    else:
        import uvicorn
        uvicorn.run(app,host='127.0.0.1',port=args.port,proxy_headers=False,access_log=False)


if __name__=='__main__':
    main()
