"""Check the compiled HAP, including both device types and the bundled offline reader."""
import json
import os
from pathlib import Path
import sys
from zipfile import ZipFile

def require(condition, message):
    if not condition:
        raise SystemExit(message)

web = Path(__file__).parent / "entry/src/main/resources/rawfile/www"
with ZipFile(sys.argv[1]) as package:
    require(package.testzip() is None, "HAP checksum error")
    manifest = json.loads(package.read("module.json"))
    app = manifest["app"]
    module = manifest["module"]
    require(app["bundleName"] == "io.github.marcelllee.joyfin", "Wrong bundle name")
    require(set(module["deviceTypes"]) == {"phone", "2in1"}, "Missing phone or PC support")
    require([p["name"] for p in module["requestPermissions"]] == ["ohos.permission.INTERNET"],
            "Unexpected permissions")
    if os.getenv("JOYFIN_VERSION"):
        require(app["versionName"] == os.environ["JOYFIN_VERSION"], "Wrong release version")
    require(package.getinfo("ets/modules.abc").file_size > 0, "Missing ArkTS module")
    prefix = "resources/rawfile/www/"
    for path in web.rglob("*"):
        if path.is_file():
            name = prefix + path.relative_to(web).as_posix()
            require(package.read(name) == path.read_bytes(), "Reader resource mismatch: " + name)
    config = package.read(prefix + "public-config.js").decode()
    for setting in ["hostedApi: false", "generationUrl: null", "mobileInstall: true", "harmonyOS: true"]:
        require(setting in config, "Unexpected service configuration")
    books = [name for name in package.namelist() if name.endswith(".epub")]
    require(books == [prefix + "books/sample.epub"], "Unexpected books in HAP")
    print("Verified HAP", app["bundleName"], app["versionName"], module["deviceTypes"])
