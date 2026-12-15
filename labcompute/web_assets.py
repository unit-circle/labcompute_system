"""Files required by the original standalone UI preview."""
COMMON={'appearance.js','art.js','project-editor.js','style.css','themes.css','editor.css','language.js',
        'covers.js','model.js','ops-preview.js','ops-state.js','jupyter-state.js','package-marks.js'}
DEMO=COMMON|{'app.js','index.html','package-import.js','jupyter-preview.js','jupyter.css','ops.css'}
PROJECT_COVERS={'chip-tray','wafer','vision','robot','dual-arm','turbine','optics','compute'}


def is_builtin_cover(cover):
    # Older clients can retain a cover named for the original project type.
    return (isinstance(cover,dict) and set(cover)=={'art'} and isinstance(cover['art'],str)
            and (cover['art'] in PROJECT_COVERS or cover['art'] in ('chips','general')))
