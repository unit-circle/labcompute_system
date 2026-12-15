"""Select editable text, an image preview, or a binary download for a project file."""
import base64
import os

from .assets import raster_info
from .core import CoreError, _text_payload, file_revision

PROBE_BYTES = 64 * 1024
RASTER_LIMIT = 8 * 1024 * 1024


def describe_file(stream, path):
    file_stat = os.fstat(stream.fileno())
    size = file_stat.st_size
    prefix = stream.read(PROBE_BYTES)
    result = {'path': path, 'size': size, 'mode': 'binary', 'revision': file_revision(file_stat)}
    raster = (prefix.startswith((b'\x89PNG\r\n\x1a\n', b'\xff\xd8\xff')) or
              (prefix.startswith(b'RIFF') and prefix[8:12] == b'WEBP'))
    if raster:
        if size <= RASTER_LIMIT:
            raw = prefix + stream.read(RASTER_LIMIT + 1 - len(prefix))
            info = raster_info(raw) if len(raw) <= RASTER_LIMIT else None
            if info:
                media, width, height = info
                return {**result, 'size': len(raw), 'mode': 'image', 'mime': media, 'width': width, 'height': height,
                        'base64': base64.b64encode(raw).decode('ascii')}
        if size > RASTER_LIMIT:
            return {**result, 'reason': 'image_preview_limit', 'preview_limit': RASTER_LIMIT}
        return result

    if prefix.startswith((b'%PDF-', b'PK\x03\x04', b'\x7fELF')):
        return result
    try:
        payload = _text_payload(stream, prefix, reject_controls=True)
    except CoreError as error:
        if error.status_code != 415:
            raise
        return result
    return {**result, 'mode': 'text', **payload}
