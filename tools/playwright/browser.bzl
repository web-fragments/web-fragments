"""Spike: unpacks a Playwright browser archive into the layout PLAYWRIGHT_BROWSERS_PATH expects."""

def _playwright_browser_impl(ctx):
    out = ctx.actions.declare_directory("browsers_%s/%s" % (ctx.label.name, ctx.attr.install_dir))
    ctx.actions.run_shell(
        inputs = [ctx.file.archive],
        outputs = [out],
        # Bazel rejects a tree with dangling symlinks, and WebKit's archive has one (WebKit.framework/Frameworks)
        command = "unzip -q {zip} -d {out} && find {out} -type l ! -exec test -e {{}} \\; -delete && touch {out}/INSTALLATION_COMPLETE {out}/DEPENDENCIES_VALIDATED".format(
            zip = ctx.file.archive.path,
            out = out.path,
        ),
        mnemonic = "PlaywrightBrowser",
    )
    return [DefaultInfo(files = depset([out]), runfiles = ctx.runfiles([out]))]

playwright_browser = rule(
    implementation = _playwright_browser_impl,
    attrs = {
        "archive": attr.label(allow_single_file = True, mandatory = True),
        # The directory name Playwright looks for, e.g. chromium_headless_shell-1255
        "install_dir": attr.string(mandatory = True),
    },
)
