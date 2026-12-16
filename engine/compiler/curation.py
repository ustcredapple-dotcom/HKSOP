"""Compile the AI selection index without copying display or manufacturing assets."""
import json
import math

GEOMETRY = (
    "opticalAxisHeightMm", "opticalFrontNormalDeg", "opticalBackfaceBlocking",
    "pbsDiagonalAngleLocalDeg", "openPortsLocalDeg", "opticalCenterMm",
    "opticalSurfaceAngleDeg", "baseBoundsMm", "collisionBoundsMm", "mountingHoleOffsetsMm",
)


def fold_directions(kit):
    """Reflect the internal beam back through each nominal CAD face at the two port heights."""
    layout = kit["layout"]
    heights = kit["mechanicalConfiguration"]
    faces = [node["faces"][0] for node in layout["opticalAssembly"]["nodes"]]
    start, end = sorted(faces, key=lambda f: abs(f["centerMm"][2] - heights["inputHeightMm"]))
    if abs(start["centerMm"][2]-heights["inputHeightMm"]) > .05 or abs(end["centerMm"][2]-heights["outputHeightMm"]) > .05:
        raise ValueError("CAD fold heights conflict with registered ports: " + kit["id"])
    internal = [b-a for a,b in zip(start["centerMm"], end["centerMm"])]
    def angle(face):
        normal = face["normal"]
        scale = 2 * sum(a*b for a,b in zip(internal,normal)) / sum(n*n for n in normal)
        x,y,z = (a-scale*b for a,b in zip(internal,normal))
        if abs(z) > .001 * math.hypot(x,y):
            raise ValueError("Periscope port is not horizontal: " + kit["id"])
        return round(math.degrees(math.atan2(y,x))) % 360
    return [angle(start), angle(end)]


def make_index(catalog, curation):
    kits = {kit["id"]: kit for kit in catalog["kits"]}
    seen = set()
    rows = []
    for group in curation["groups"]:
        primitive = group["primitive"]
        if primitive not in curation["parameters"] or group["tier"] not in (1, 2):
            raise ValueError(f"Invalid selection group: {primitive}")
        for kit_id in group["kitIds"]:
            kit = kits[kit_id]
            geometry = kit["layout"]
            if kit_id in seen or kit.get("libraryVisibility") == "compatibility-only" or kit.get("lifecycle", {}).get("canCreate") is False:
                raise ValueError(f"Unavailable or duplicate selectable kit: {kit_id}")
            seen.add(kit_id)
            parameters = dict(group["parameters"])
            if primitive == "height_shift":
                parameters.update({key: kit["mechanicalConfiguration"][key] for key in curation["heightLookup"][1:]})
            if primitive == "source":
                ports = geometry.get("opticalPortsMm") or [{}]
                parameters["wavelengthNm"] = ports[0].get("wavelengthNm") or geometry.get("opticalDefaults", {}).get("source", {}).get("wavelengthNm") or kit.get("sourceReport", {}).get("wavelengthNm")
            row = {"kitId":kit_id, "primitive":primitive, "tier":group["tier"], "parameters":parameters}
            if primitive == "height_shift":
                row["foldDirectionsLocalDeg"] = fold_directions(kit)
            row.update({key: geometry.get(key) for key in GEOMETRY})
            if primitive in ("source", "fiber_port"):
                port = (geometry.get("opticalPortsMm") or [{}])[0]
                direction = geometry.get("opticalDirectionDeg")
                if direction is None and None not in (port.get("directionX"), port.get("directionY")):
                    direction = math.degrees(math.atan2(port["directionY"], port["directionX"]))
                row["portDirectionLocalDeg"] = direction
                if not row["opticalCenterMm"] and None not in (port.get("xMm"), port.get("yMm")):
                    row["opticalCenterMm"] = {k:port[k] for k in ("xMm","yMm")}
            row["mechanicalAxisOffsetMm"] = geometry.get("mechanicalAxisOffsetMm", 0)
            row["clearApertureMm"] = geometry.get("opticalClearApertureMm") or geometry.get("opticalDefaults", {}).get("clearApertureMm")
            row["planningApertureMm"] = geometry.get("planningApertureMm")
            row["placementAllowed"] = geometry.get("placementAllowed", True)
            if "selectionReview" in kit:
                row["selectionReview"] = kit["selectionReview"]
            rows.append(row)
    implicit = set(curation["implicitKitIds"])
    hidden = set(curation["tier3KitIds"])
    if seen & (implicit | hidden) or hidden & implicit or (implicit | hidden | seen) != set(kits) or curation.get("defaultTier") != 3:
        raise ValueError("Curation must classify every kit exactly once")
    if set(curation["boardScopes"]) != {b["id"] for b in catalog["registeredBoards"]}:
        raise ValueError("Curation must classify every registered board")
    return {"format":"hksop-ai-slim-v1", "catalogVersion":catalog["version"], "primitives":curation["parameters"],
            "defaultBoard":curation["defaultBoard"], "standardGaps":curation["standardGaps"], "kits":rows}


def serialize(index):
    def slim(value):
        if isinstance(value, list): return [slim(x) for x in value]
        if isinstance(value, dict): return {k:slim(v) for k,v in value.items()}
        if isinstance(value, float):
            v = round(value, 6)
            return int(v) if v.is_integer() else v
        return value
    data = (json.dumps(slim(index), ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()
    if len(data) >= 200_000: raise ValueError(f"AI index exceeds 200 kB: {len(data)} bytes")
    return data


def design_catalog(catalog, source):
    """Derive a planning view from just the registered packages in this checkout."""
    import copy
    import fnmatch
    catalog = copy.deepcopy(catalog)
    selection = json.loads((source / "selection.json").read_bytes())
    ports = json.loads((source / "nominal-ports.json").read_bytes())
    eligible = {}
    references = []
    for kit in catalog["kits"]:
        key = kit["id"]
        if (kit.get("libraryVisibility") == "compatibility-only"
                or kit.get("lifecycle", {}).get("canCreate") is False):
            continue
        datum = ports.get(key)
        if datum:
            if kit.get("assemblyReference", {}).get("sourceStepSha256") != datum["sourceStepSha256"]:
                # A different assembly needs a fresh port review, never inherit the old normals.
                references.append(key)
                continue
            kit["layout"].update(datum["layout"])
        eligible[key] = kit

    used = set()
    groups = []
    for rule in selection["groups"]:
        ids = [key for pattern in rule["kitIds"] for key in eligible if fnmatch.fnmatchcase(key, pattern)]
        if ids:
            groups.append(dict(rule, kitIds=ids))
            used.update(ids)
    selection.update(groups=groups, implicitKitIds=[],
                     boardScopes=[r["id"] for r in catalog["registeredBoards"]],
                     tier3KitIds=sorted({k["id"] for k in catalog["kits"]} - used),
                     pendingPortReviews=references)
    return catalog, selection
