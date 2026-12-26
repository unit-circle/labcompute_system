"""Restore the pinned Windows SSH assemblies into the project build directory."""
import argparse
import hashlib
import json
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZipFile

def restore(output,cache):
    cache.mkdir(parents=True,exist_ok=True)
    license_file = Path(__file__).with_name('SSH.NET-LICENSE.txt')
    (output / license_file.name).write_bytes(license_file.read_bytes())
    print(license_file.name)
    for item in json.loads(Path(__file__).with_name('ssh-packages.json').read_text()):
        name,version=item['name'],item['version']
        filename=name+'.'+version+'.nupkg'
        local=cache/'packages'/(name+'.'+version)/filename
        if not local.exists():
            local=cache/filename
        if not local.exists():
            url='https://api.nuget.org/v3-flatcontainer/'+name.lower()+'/'+version+'/'+filename.lower()
            with urlopen(url,timeout=60) as response:
                data=response.read()
            if hashlib.sha256(data).hexdigest()!=item['sha256']:
                raise ValueError('Invalid registry package: '+name)
            local.write_bytes(data)
        if hashlib.sha256(local.read_bytes()).hexdigest()!=item['sha256']:
            raise ValueError('Invalid cached package: '+name)
        with ZipFile(local) as archive:
            for entry in item['files']:
                path=output/Path(entry).name
                path.write_bytes(archive.read(entry))
                print(path.name)
            for entry in archive.namelist():
                if '/' not in entry and (entry.lower().startswith(('license','third-party-notices','thirdpartynotices')) or entry.lower().endswith('.nuspec')):
                    # NuGet metadata already names its package. Repeating the name
                    # can exceed the Windows path limit during side-by-side upgrades.
                    path=output/(entry if entry.casefold()==(name+'.nuspec').casefold() else name+'-'+entry)
                    path.write_bytes(archive.read(entry))
                    print(path.name)

if __name__=='__main__':
    arg=argparse.ArgumentParser()
    arg.add_argument('output',type=Path)
    arg.add_argument('cache',type=Path)
    args=arg.parse_args()
    restore(args.output,args.cache)
