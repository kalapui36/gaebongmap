"""GLB → glTF(JSON) 변환. 텍스처는 개별 .jpg/.png 파일로, 형상 버퍼는 JSON 안에 base64로 넣는다.
claude.ai 아티팩트처럼 .glb/.bin 파일을 제공하지 않는 정적 호스팅에 올릴 때 사용한다.
사용법: python3 scripts/glb-to-gltf.py 입력.glb 출력폴더 [이름]
"""
import base64, json, os, struct, sys

src, out_dir = sys.argv[1], sys.argv[2]
name = sys.argv[3] if len(sys.argv) > 3 else 'gaebong-campus'
data = open(src, 'rb').read()
assert data[:4] == b'glTF'
pos = 12
doc, binchunk = None, b''
while pos < len(data):
    length, ctype = struct.unpack('<II', data[pos:pos + 8])
    chunk = data[pos + 8:pos + 8 + length]
    if ctype == 0x4E4F534A:
        doc = json.loads(chunk)
    elif ctype == 0x004E4942:
        binchunk = chunk
    pos += 8 + length

tex_dir = os.path.join(out_dir, 'textures')
os.makedirs(tex_dir, exist_ok=True)
views = doc['bufferViews']
image_views = set()
for i, img in enumerate(doc.get('images', [])):
    bv = views[img.pop('bufferView')]
    ext = 'png' if img.get('mimeType') == 'image/png' else 'jpg'
    fname = f"{i:02d}-{img.get('name', 'image')}.{ext}"
    start = bv.get('byteOffset', 0)
    with open(os.path.join(tex_dir, fname), 'wb') as f:
        f.write(binchunk[start:start + bv['byteLength']])
    img['uri'] = f'textures/{fname}'
    img.pop('mimeType', None)
    image_views.add(id(bv))

# 이미지 외 bufferView만 새 버퍼에 담고 인덱스를 다시 매긴다
new_views, remap, buf = [], {}, bytearray()
for old_i, bv in enumerate(views):
    if id(bv) in image_views:
        continue
    start = bv.get('byteOffset', 0)
    while len(buf) % 4:
        buf.append(0)
    nb = dict(bv)
    nb['byteOffset'] = len(buf)
    buf += binchunk[start:start + bv['byteLength']]
    remap[old_i] = len(new_views)
    new_views.append(nb)
doc['bufferViews'] = new_views
for acc in doc.get('accessors', []):
    if 'bufferView' in acc:
        acc['bufferView'] = remap[acc['bufferView']]
    sp = acc.get('sparse')
    if sp:
        sp['indices']['bufferView'] = remap[sp['indices']['bufferView']]
        sp['values']['bufferView'] = remap[sp['values']['bufferView']]
doc['buffers'] = [{'byteLength': len(buf), 'uri': 'data:application/octet-stream;base64,' + base64.b64encode(bytes(buf)).decode()}]
out = os.path.join(out_dir, f'{name}.gltf.json')
with open(out, 'w') as f:
    json.dump(doc, f, separators=(',', ':'), ensure_ascii=False)
print(out, os.path.getsize(out), 'geometry bytes', len(buf), 'textures', len(doc.get('images', [])))
