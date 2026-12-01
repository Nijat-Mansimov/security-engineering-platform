#!/usr/bin/env python3
"""Checks src/lib/api against the backend's real response examples.

Reports (1) list-shape mismatches (array vs {items}) and (2) fields typed as a
primitive whose real value is an object or array. Usage:

  python3 scripts/check-api-contract.py [path/to/response-examples.json]

Default path: ../security-engineering-platform/docs/api/response-examples.json
"""
import json
import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
examples_path = Path(sys.argv[1]) if len(sys.argv) > 1 else root.parent / 'security-engineering-platform/docs/api/response-examples.json'
ex = json.loads(examples_path.read_text())['examples']
types = (root / 'src/lib/api/types.ts').read_text()
src = (root / 'src/lib/api/client.ts').read_text()

ifaces = {}
for name, ext, body in re.findall(r'export interface (\w+)(?:<[^>]*>)?(?: extends (\w+))?\s*\{(.*?)\n\}', types, re.S):
    ifaces[name] = (ext, {k: t.strip() for k, t in re.findall(r'^\s{2}(\w+)\??:\s*([^;]+);', body, re.M)})


def props(name):
    ext, own = ifaces.get(name, (None, {}))
    merged = dict(props(ext)) if ext else {}
    merged.update(own)
    return merged


def norm(path):
    path = re.sub(r'\$\{buildQueryString\([^}]*\)\}', '', path)
    path = re.sub(r'\$\{encodeURIComponent\((\w+)\)\}', '{}', path)
    return re.sub(r'\$\{\w+\}', '{}', path)


by_route = {}
for key, value in ex.items():
    method, path = key.split(' ', 1)
    path = re.sub(r'\{[^}]+\}', '{}', path.split(' (')[0].split('?')[0])
    if value['status'] < 400:
        by_route.setdefault((method, path), []).append(value['response'])

primitive = re.compile(r"^(string|number|boolean)(\s*\|\s*null)?$|^'")
problems = set()


def check(name, obj, where):
    if not isinstance(obj, dict) or name not in ifaces:
        return
    for field, typ in props(name).items():
        if field not in obj:
            continue
        value = obj[field]
        if primitive.match(typ) and isinstance(value, (dict, list)):
            problems.add(f'{name}.{field}: typed "{typ}" but the API returns {type(value).__name__} ({where})')
        base = re.sub(r'\[\]|\s*\|\s*null', '', typ).strip()
        if base in ifaces:
            for item in (value[:2] if isinstance(value, list) else [value]):
                check(base, item, where)


for typ, method, path in re.findall(r"request<([^()]+?)>\(\s*'([A-Z]+)',\s*[`']([^`']+)[`']", src, re.S):
    typ = typ.strip()
    route = (method, norm(path))
    for response in by_route.get(route, []):
        declared = 'array' if typ.endswith('[]') else 'page' if 'CursorPage' in typ else 'items' if typ.startswith('{ items') else 'object'
        actual = 'array' if isinstance(response, list) else 'page' if isinstance(response, dict) and 'nextCursor' in response else 'items' if isinstance(response, dict) and 'items' in response and declared != 'object' else 'object'
        if declared != actual:
            problems.add(f'{method} {route[1]}: client declares {declared}, API returns {actual}')
        name = re.sub(r'^(CursorPage<|\{ items: )|(>|\[\] \}|\[\])$', '', typ).strip('[] ')
        objs = response if isinstance(response, list) else response.get('items', []) if declared in ('page', 'items') else [response]
        for obj in objs[:2]:
            check(name, obj, f'{method} {route[1]}')

if problems:
    print('\n'.join(sorted(problems)))
    sys.exit(1)
print(f'API contract OK ({len(by_route)} example routes checked)')
