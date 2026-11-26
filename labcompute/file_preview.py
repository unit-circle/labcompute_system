"""Open a project file for the full-page viewer without loading large artifacts."""
import base64
import codecs
import os
import re

from .assets import raster_info
from .core import TEXT_LIMIT, _fingerprint, file_revision

EXCERPT_BYTES = 64 * 1024
RASTER_LIMIT = 8 * 1024 * 1024
CONTROL_BYTES = re.compile(rb'[\x00-\x08\x0b\x0e-\x1f\x7f]')


def text_content(raw, *, partial=False):
    if CONTROL_BYTES.search(raw):
        return None
    try:
        return codecs.getincrementaldecoder('utf-8')().decode(raw, final=not partial)
    except UnicodeDecodeError:
        return None


def describe_file(stream, path):
    file_stat = os.fstat(stream.fileno())
    size = file_stat.st_size
    prefix = stream.read(EXCERPT_BYTES)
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

    # Only text needs the rest. A model checkpoint or an archive may be several GiB.
    excerpt = text_content(prefix, partial=True)
    if excerpt is None or prefix.startswith((b'%PDF-', b'PK\x03\x04', b'\x7fELF')):
        return result
    if size <= TEXT_LIMIT:
        raw = prefix + stream.read(TEXT_LIMIT + 1 - len(prefix))
        if len(raw) <= TEXT_LIMIT:
            content = text_content(raw)
            if content is None:
                return result
            return {**result, 'size': len(raw), 'mode': 'text', 'content': content, 'etag': _fingerprint(raw)}
        size = os.fstat(stream.fileno()).st_size
    # A training log is often opened for its latest lines. Read only its last window.
    offset = max(0, size - EXCERPT_BYTES)
    stream.seek(offset)
    end = stream.read(EXCERPT_BYTES)
    if offset:
        # A byte-aligned window can begin inside a UTF-8 character.
        skip = 0
        while skip < min(3, len(end)) and end[skip] & 0xc0 == 0x80:
            skip += 1
        end = end[skip:]
    return {**result, 'size': size, 'mode': 'excerpt', 'content': excerpt, 'tail': text_content(end, partial=True)}
