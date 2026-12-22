#!/usr/bin/env python3
"""Validate a Mewdraw diagram spec (`mewdraw: model/v1`) without any third-party package.

Usage
  python check_spec.py mewdraw-dbt.mewdraw.yml          # human-readable, exit 1 on problems
  python check_spec.py spec.json --json                 # errors as JSON [{path, message}]
  python check_spec.py spec.yml --dump                  # print the parsed document as JSON (debugging)

The rules are the ones the Mewdraw app applies on import: the JSON Schema in
`../references/model-v1.schema.json` (interpreted here) plus cross-reference checks (unique ids,
known groups, edge endpoints and columns). A TypeScript test runs both implementations on the same
documents and requires identical errors, so a spec that passes here imports cleanly.

YAML support is a deliberate subset: block mappings and sequences, flow `{}` / `[]`, plain and
quoted scalars, comments. That is everything `extract.py` writes. Anchors, tags, block scalars
(`|`, `>`) and multi-line scalars are rejected with their line number; write long text as one
double-quoted line instead.
"""
from __future__ import annotations

import json
import os
import re
import sys
from typing import Any, Dict, List, Optional, Tuple

MAX_ERRORS = 100
TABLE_KINDS = ("source", "seed", "model", "snapshot")
SCHEMA_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "references", "model-v1.schema.json")


class YamlError(ValueError):
    def __init__(self, line: int, message: str) -> None:
        super().__init__("line %d: %s" % (line, message))
        self.line = line
        self.reason = message


# --------------------------------------------------------------------------------------------
# YAML subset parser
# --------------------------------------------------------------------------------------------

def _strip_comment(text: str) -> str:
    quote = ""
    for i, ch in enumerate(text):
        if quote:
            if ch == "\\" and quote == '"':
                continue
            if ch == quote:
                quote = ""
        elif ch in "\"'" and (i == 0 or text[i - 1] in " \t[{,:-"):
            quote = ch
        elif ch == "#" and (i == 0 or text[i - 1] in " \t"):
            return text[:i]
    return text


_INT = re.compile(r"^[-+]?[0-9]+$")
_FLOAT = re.compile(r"^[-+]?(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?$")


def _plain(token: str) -> Any:
    if token in ("", "~", "null", "Null", "NULL"):
        return None
    if token in ("true", "True", "TRUE"):
        return True
    if token in ("false", "False", "FALSE"):
        return False
    if _INT.match(token):
        return int(token)
    if _FLOAT.match(token):
        return float(token)
    return token


class _Flow:
    """Recursive-descent parser for one flow collection or scalar occupying the whole text."""

    def __init__(self, text: str, line: int) -> None:
        self.s, self.i, self.line = text, 0, line

    def fail(self, message: str) -> YamlError:
        return YamlError(self.line, message)

    def ws(self) -> None:
        while self.i < len(self.s) and self.s[self.i] in " \t":
            self.i += 1

    def parse(self) -> Any:
        value = self.value()
        self.ws()
        if self.i != len(self.s):
            raise self.fail("unexpected text after value: %r" % self.s[self.i:self.i + 20])
        return value

    def value(self) -> Any:
        self.ws()
        if self.i >= len(self.s):
            raise self.fail("missing value")
        ch = self.s[self.i]
        if ch == "{":
            return self.mapping()
        if ch == "[":
            return self.sequence()
        if ch == '"':
            return self.double()
        if ch == "'":
            return self.single()
        if ch in "&*!|>@`%":
            raise self.fail("unsupported YAML construct %r; use plain, quoted, {flow} or [flow] values" % ch)
        start = self.i
        while self.i < len(self.s) and self.s[self.i] not in ",]}":
            if self.s[self.i] == ":" and (self.i + 1 == len(self.s) or self.s[self.i + 1] in " ,]}"):
                break
            self.i += 1
        return _plain(self.s[start:self.i].strip())

    def double(self) -> str:
        start = self.i
        self.i += 1
        while self.i < len(self.s):
            if self.s[self.i] == "\\":
                self.i += 2
                continue
            if self.s[self.i] == '"':
                self.i += 1
                try:
                    return json.loads(self.s[start:self.i])
                except ValueError:
                    raise self.fail("unsupported escape in double-quoted string %s" % self.s[start:self.i][:40])
            self.i += 1
        raise self.fail("unterminated double-quoted string")

    def single(self) -> str:
        out = ""
        self.i += 1
        while self.i < len(self.s):
            if self.s[self.i] == "'":
                if self.s[self.i + 1:self.i + 2] == "'":
                    out += "'"
                    self.i += 2
                    continue
                self.i += 1
                return out
            out += self.s[self.i]
            self.i += 1
        raise self.fail("unterminated single-quoted string")

    def key(self) -> str:
        self.ws()
        if self.s[self.i:self.i + 1] == '"':
            return self.double()
        if self.s[self.i:self.i + 1] == "'":
            return self.single()
        start = self.i
        while self.i < len(self.s) and not (self.s[self.i] == ":" and (self.i + 1 == len(self.s) or self.s[self.i + 1] in " ,]}")):
            self.i += 1
        return self.s[start:self.i].strip()

    def mapping(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        self.i += 1
        while True:
            self.ws()
            if self.s[self.i:self.i + 1] == "}":
                self.i += 1
                return out
            name = self.key()
            self.ws()
            if self.s[self.i:self.i + 1] != ":":
                raise self.fail("expected ':' after key %r" % name)
            self.i += 1
            if name in out:
                raise self.fail("duplicate key %r" % name)
            out[name] = self.value()
            self.ws()
            if self.s[self.i:self.i + 1] == ",":
                self.i += 1
            elif self.s[self.i:self.i + 1] != "}":
                raise self.fail("expected ',' or '}' in flow mapping")

    def sequence(self) -> List[Any]:
        out: List[Any] = []
        self.i += 1
        while True:
            self.ws()
            if self.s[self.i:self.i + 1] == "]":
                self.i += 1
                return out
            out.append(self.value())
            self.ws()
            if self.s[self.i:self.i + 1] == ",":
                self.i += 1
            elif self.s[self.i:self.i + 1] != "]":
                raise self.fail("expected ',' or ']' in flow sequence")


def _split_key(content: str, line: int) -> Optional[Tuple[str, str]]:
    """`key: rest` / `"key": rest` / `key:` -> (key, rest); None when the text is not a mapping entry."""
    if content[:1] in "\"'":
        flow = _Flow(content, line)
        name = flow.double() if content[0] == '"' else flow.single()
        if content[flow.i:flow.i + 1] == ":" and (flow.i + 1 == len(content) or content[flow.i + 1] == " "):
            return name, content[flow.i + 1:].strip()
        return None
    for i, ch in enumerate(content):
        if ch == ":" and (i + 1 == len(content) or content[i + 1] == " "):
            return content[:i].strip(), content[i + 1:].strip()
        if ch in "{[":
            return None
    return None


def parse_yaml(text: str) -> Any:
    lines: List[Tuple[int, str, int]] = []   # (indent, content, 1-based line number)
    for number, raw in enumerate(text.split("\n"), 1):
        if "\t" in raw[: len(raw) - len(raw.lstrip(" \t"))]:
            raise YamlError(number, "tabs are not allowed for indentation")
        stripped = _strip_comment(raw.rstrip("\r")).rstrip()
        if stripped.strip() == "" or stripped.strip() in ("---",):
            continue
        indent = len(stripped) - len(stripped.lstrip(" "))
        lines.append((indent, stripped.strip(), number))
    if not lines:
        raise YamlError(1, "the document is empty")
    value, pos = _block(lines, 0, lines[0][0])
    if pos != len(lines):
        raise YamlError(lines[pos][2], "unexpected indentation")
    return value


def _scalar_or_flow(text: str, line: int) -> Any:
    return _Flow(text, line).parse()


def _block(lines: List[Tuple[int, str, int]], pos: int, indent: int) -> Tuple[Any, int]:
    content, number = lines[pos][1], lines[pos][2]
    if content == "-" or content.startswith("- "):
        return _sequence(lines, pos, indent)
    if _split_key(content, number) is not None:
        return _mapping(lines, pos, indent)
    return _scalar_or_flow(content, number), pos + 1


def _mapping(lines: List[Tuple[int, str, int]], pos: int, indent: int) -> Tuple[Dict[str, Any], int]:
    out: Dict[str, Any] = {}
    while pos < len(lines) and lines[pos][0] == indent:
        content, number = lines[pos][1], lines[pos][2]
        entry = _split_key(content, number)
        if entry is None:
            raise YamlError(number, "expected 'key: value'")
        name, rest = entry
        if name in out:
            raise YamlError(number, "duplicate key %r" % name)
        pos += 1
        if rest == "":
            if pos < len(lines) and (lines[pos][0] > indent or (lines[pos][0] == indent and lines[pos][1].startswith("- "))):
                out[name], pos = _block(lines, pos, lines[pos][0])
            else:
                out[name] = None
        else:
            if rest[0] in "|>":
                raise YamlError(number, "block scalars (| and >) are not supported; write the text as one double-quoted line")
            out[name] = _scalar_or_flow(rest, number)
            if pos < len(lines) and lines[pos][0] > indent:
                raise YamlError(lines[pos][2], "multi-line values are not supported; write the value on one line")
    if pos < len(lines) and lines[pos][0] > indent:
        raise YamlError(lines[pos][2], "unexpected indentation")
    return out, pos


def _sequence(lines: List[Tuple[int, str, int]], pos: int, indent: int) -> Tuple[List[Any], int]:
    out: List[Any] = []
    while pos < len(lines) and lines[pos][0] == indent and (lines[pos][1] == "-" or lines[pos][1].startswith("- ")):
        content, number = lines[pos][1], lines[pos][2]
        item = content[1:].strip()
        if item == "":
            pos += 1
            if pos < len(lines) and lines[pos][0] > indent:
                value, pos = _block(lines, pos, lines[pos][0])
            else:
                value = None
            out.append(value)
            continue
        if _split_key(item, number) is not None and item[0] not in "{[":
            # Re-read as a mapping whose first key sits after the dash.
            inner_indent = indent + (len(content) - len(item))
            lines = lines[:pos] + [(inner_indent, item, number)] + lines[pos + 1:]
            value, pos = _mapping(lines, pos, inner_indent)
            out.append(value)
            continue
        if item[0] in "|>":
            raise YamlError(number, "block scalars (| and >) are not supported")
        out.append(_scalar_or_flow(item, number))
        pos += 1
    return out, pos


# --------------------------------------------------------------------------------------------
# Validator (mirror of packages/spec/src/validate.ts; messages are identical on purpose)
# --------------------------------------------------------------------------------------------

def _load_schema() -> Dict[str, Any]:
    with open(SCHEMA_PATH, "r", encoding="utf-8") as fh:
        return json.load(fh)


def _type_name(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, list):
        return "array"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, str):
        return "string"
    return "object"


def _show(value: Any) -> str:
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, bool):
        return "true" if value else "false"
    if value is None:
        return "null"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def _matches_type(value: Any, kind: str) -> bool:
    if kind == "integer":
        return not isinstance(value, bool) and (isinstance(value, int) or (isinstance(value, float) and value.is_integer()))
    if kind == "number":
        return not isinstance(value, bool) and isinstance(value, (int, float))
    if kind == "array":
        return isinstance(value, list)
    if kind == "object":
        return isinstance(value, dict)
    if kind == "null":
        return value is None
    if kind == "string":
        return isinstance(value, str)
    if kind == "boolean":
        return isinstance(value, bool)
    return False


def _distance(a: str, b: str) -> int:
    if abs(len(a) - len(b)) > 2:
        return 3
    prev = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        row = [i]
        for j in range(1, len(b) + 1):
            row.append(min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (0 if a[i - 1] == b[j - 1] else 1)))
        prev = row
    return prev[len(b)]


def _suggest(word: str, candidates: List[str]) -> Optional[str]:
    best, best_distance = None, 3
    for candidate in candidates:
        d = _distance(word, candidate)
        if d < best_distance:
            best, best_distance = candidate, d
    return best


def _child(path: str, key: str) -> str:
    return "%s.%s" % (path, key) if path else key


class Validator:
    def __init__(self) -> None:
        self.root = _load_schema()
        self.errors: List[Dict[str, str]] = []

    def push(self, path: str, message: str) -> None:
        if len(self.errors) < MAX_ERRORS:
            self.errors.append({"path": path, "message": message})

    def resolve(self, schema: Dict[str, Any]) -> Dict[str, Any]:
        ref = schema.get("$ref")
        if not ref:
            return schema
        return self.root["definitions"][ref.replace("#/definitions/", "")]

    def walk(self, value: Any, schema_in: Dict[str, Any], path: str, errors: Optional[List[Dict[str, str]]] = None) -> None:
        sink = self.errors if errors is None else errors
        if len(sink) >= MAX_ERRORS:
            return

        def fail(message: str, p: Optional[str] = None) -> None:
            if len(sink) < MAX_ERRORS:
                sink.append({"path": path if p is None else p, "message": message})

        schema = self.resolve(schema_in)
        if "oneOf" in schema:
            self.discriminated(value, schema["oneOf"], path, sink)
            return
        if "const" in schema and value != schema["const"]:
            fail("must be %s (got %s)" % (_show(schema["const"]), _show(value)))
            return
        if "enum" in schema and value not in schema["enum"]:
            hint = _suggest(value, [str(v) for v in schema["enum"]]) if isinstance(value, str) else None
            fail("must be one of %s (got %s)%s" % (", ".join(str(v) for v in schema["enum"]), _show(value), "; did you mean %s?" % hint if hint else ""))
            return
        if "type" in schema:
            types = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
            if not any(_matches_type(value, t) for t in types):
                wanted = " or ".join("%s %s" % ("an" if t[0] in "aeiou" else "a", t) for t in types)
                fail("must be %s (got %s)" % (wanted, _type_name(value)))
                return
        if isinstance(value, str):
            if "minLength" in schema and len(value) < schema["minLength"]:
                fail("must not be empty")
            if "maxLength" in schema and len(value) > schema["maxLength"]:
                fail("must be at most %d characters (got %d)" % (schema["maxLength"], len(value)))
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            if "minimum" in schema and value < schema["minimum"]:
                fail("must be >= %s (got %s)" % (_show(schema["minimum"]), _show(value)))
            if "maximum" in schema and value > schema["maximum"]:
                fail("must be <= %s (got %s)" % (_show(schema["maximum"]), _show(value)))
        if isinstance(value, list):
            if "minItems" in schema and len(value) < schema["minItems"]:
                fail("must have at least %d item%s" % (schema["minItems"], "" if schema["minItems"] == 1 else "s"))
            if "items" in schema:
                for i, item in enumerate(value):
                    self.walk(item, schema["items"], "%s[%d]" % (path, i), sink)
            return
        if isinstance(value, dict):
            self.object_keywords(value, schema, path, sink)

    def object_keywords(self, obj: Dict[str, Any], schema: Dict[str, Any], path: str, sink: List[Dict[str, str]]) -> None:
        props = schema.get("properties", {})
        for key in schema.get("required", []):
            if key not in obj and len(sink) < MAX_ERRORS:
                sink.append({"path": _child(path, key), "message": "is required"})
        patterns = [re.compile(p) for p in schema.get("patternProperties", {})]
        for key, val in obj.items():
            if key in props:
                self.walk(val, props[key], _child(path, key), sink)
            elif not any(p.search(key) for p in patterns) and schema.get("additionalProperties") is False:
                hint = _suggest(key, list(props))
                message = "unknown property; did you mean %s?" % hint if hint else "unknown property; allowed: %s" % ", ".join(props)
                if len(sink) < MAX_ERRORS:
                    sink.append({"path": _child(path, key), "message": message})
        if "if" in schema and "then" in schema:
            probe: List[Dict[str, str]] = []
            self.walk(obj, schema["if"], path, probe)
            if not probe:
                self.walk(obj, schema["then"], path, sink)

    def discriminated(self, value: Any, branches: List[Dict[str, Any]], path: str, sink: List[Dict[str, str]]) -> None:
        resolved = [self.resolve(b) for b in branches]
        tags = [b["properties"]["type"]["const"] for b in resolved if isinstance(b.get("properties", {}).get("type", {}).get("const"), str)]
        if not isinstance(value, dict):
            sink.append({"path": path, "message": "must be an object (got %s)" % _type_name(value)})
            return
        tag = value.get("type", None)
        if "type" not in value or tag not in tags:
            hint = _suggest(tag, tags) if isinstance(tag, str) else None
            if "type" not in value:
                message = "is required (one of %s)" % ", ".join(tags)
            else:
                message = "must be one of %s (got %s)%s" % (", ".join(tags), _show(tag), "; did you mean %s?" % hint if hint else "")
            sink.append({"path": _child(path, "type"), "message": message})
            return
        self.walk(value, resolved[tags.index(tag)], path, sink)

    def cross_check(self, spec: Dict[str, Any]) -> None:
        push = self.push
        group_ids: Dict[str, int] = {}
        for i, g in enumerate(spec.get("groups", [])):
            if g["id"] in group_ids:
                push("groups[%d].id" % i, "duplicate group id %s (first used at groups[%d])" % (_show(g["id"]), group_ids[g["id"]]))
            else:
                group_ids[g["id"]] = i
        nodes: Dict[str, int] = {}
        columns: Dict[str, set] = {}
        for i, n in enumerate(spec["nodes"]):
            first = nodes.get(n["id"])
            if first is not None:
                push("nodes[%d].id" % i, "duplicate node id %s (first used at nodes[%d])" % (_show(n["id"]), first))
            else:
                nodes[n["id"]] = i
            if "group" in n and n["group"] not in group_ids:
                hint = _suggest(n["group"], list(group_ids))
                push("nodes[%d].group" % i, "unknown group %s%s (declare it in groups)" % (_show(n["group"]), "; did you mean %s?" % hint if hint else ""))
            seen: Dict[str, int] = {}
            names = set()
            for j, c in enumerate(n.get("columns", [])):
                if c["name"] in seen:
                    push("nodes[%d].columns[%d].name" % (i, j), "duplicate column %s (first used at columns[%d])" % (_show(c["name"]), seen[c["name"]]))
                else:
                    seen[c["name"]] = j
                names.add(c["name"])
            if first is None:
                columns[n["id"]] = names

        def unknown_node(path: str, node_id: str) -> None:
            hint = _suggest(node_id, list(nodes))
            push(path, "unknown node %s%s" % (_show(node_id), "; did you mean %s?" % _show(hint) if hint else ""))

        for i, e in enumerate(spec.get("edges", [])):
            base = "edges[%d]" % i
            if e["type"] == "lineage":
                if e["from"] not in nodes:
                    unknown_node(base + ".from", e["from"])
                if e["to"] not in nodes:
                    unknown_node(base + ".to", e["to"])
                if e["from"] == e["to"]:
                    push(base + ".to", "a lineage edge cannot connect a node to itself")
                continue
            for side in ("from", "to"):
                end = e[side]
                idx = nodes.get(end["node"])
                if idx is None:
                    unknown_node("%s.%s.node" % (base, side), end["node"])
                    continue
                node = spec["nodes"][idx]
                if node["kind"] not in TABLE_KINDS:
                    push("%s.%s.node" % (base, side), "%s has kind %s; relationships connect source, seed, model or snapshot nodes" % (_show(end["node"]), node["kind"]))
                    continue
                known = columns.get(end["node"], set())
                for j, c in enumerate(end["columns"]):
                    if c in known:
                        continue
                    hint = _suggest(c, list(known))
                    push("%s.%s.columns[%d]" % (base, side, j), "node %s has no column %s%s" % (_show(end["node"]), _show(c), "; did you mean %s?" % _show(hint) if hint else ""))
            if len(e["from"]["columns"]) != len(e["to"]["columns"]):
                push(base + ".to.columns", "must list as many columns as from.columns (%d), got %d" % (len(e["from"]["columns"]), len(e["to"]["columns"])))
            if e.get("ambiguous") is True and e["origin"] != "inferred":
                push(base + ".ambiguous", "only inferred edges can be ambiguous (origin is %s)" % _show(e["origin"]))
            if "discriminator" in e:
                if e.get("ambiguous") is not True:
                    push(base + ".discriminator", "requires ambiguous: true")
                known = columns.get(e["from"]["node"])
                col = e["discriminator"]["column"]
                if known and col not in known:
                    hint = _suggest(col, list(known))
                    push(base + ".discriminator.column", "node %s has no column %s%s" % (_show(e["from"]["node"]), _show(col), "; did you mean %s?" % _show(hint) if hint else ""))

        view_ids: Dict[str, int] = {}
        for i, v in enumerate(spec.get("views", [])):
            if v["id"] in view_ids:
                push("views[%d].id" % i, "duplicate view id %s (first used at views[%d])" % (_show(v["id"]), view_ids[v["id"]]))
            else:
                view_ids[v["id"]] = i
            include = v.get("include", {})
            for j, node_id in enumerate(include.get("nodes", [])):
                if node_id not in nodes:
                    unknown_node("views[%d].include.nodes[%d]" % (i, j), node_id)
            for j, gid in enumerate(include.get("groups", [])):
                if gid not in group_ids:
                    push("views[%d].include.groups[%d]" % (i, j), "unknown group %s" % _show(gid))


def validate(document: Any) -> List[Dict[str, str]]:
    v = Validator()
    v.walk(document, v.root, "")
    if not v.errors:
        v.cross_check(document)
    return v.errors


def load_document(path: str) -> Any:
    with open(path, "r", encoding="utf-8") as fh:
        text = fh.read()
    if text.lstrip().startswith("{"):
        return json.loads(text)
    return parse_yaml(text)


def main(argv: List[str]) -> int:
    as_json = "--json" in argv
    paths = [a for a in argv if not a.startswith("--")]
    if len(paths) != 1:
        sys.stderr.write("usage: check_spec.py SPEC_FILE [--json]\n")
        return 2
    try:
        document = load_document(paths[0])
    except (OSError, ValueError) as exc:
        message = exc.reason if isinstance(exc, YamlError) else str(exc)
        line = "line %d: " % exc.line if isinstance(exc, YamlError) else ""
        errors = [{"path": "", "message": "cannot read the spec: %s%s" % (line, message)}]
        sys.stdout.write(json.dumps(errors) + "\n" if as_json else "(root): %s\n" % errors[0]["message"])
        return 1
    if "--dump" in argv:
        sys.stdout.write(json.dumps(document, ensure_ascii=False) + "\n")
        return 0
    errors = validate(document)
    if as_json:
        sys.stdout.write(json.dumps(errors, ensure_ascii=False) + "\n")
        return 1 if errors else 0
    if errors:
        for e in errors:
            sys.stdout.write("%s: %s\n" % (e["path"] or "(root)", e["message"]))
        if len(errors) >= MAX_ERRORS:
            sys.stdout.write("(stopped after %d errors)\n" % MAX_ERRORS)
        return 1
    edges = document.get("edges", [])
    inferred = sum(1 for e in edges if e.get("type") == "relationship" and e.get("origin") == "inferred")
    sys.stdout.write("ok: %d nodes, %d edges (%d inferred) conform to mewdraw: model/v1\n" % (len(document["nodes"]), len(edges), inferred))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
