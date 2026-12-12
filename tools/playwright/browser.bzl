"""Spike: unpacks a Playwright browser archive into the layout PLAYWRIGHT_BROWSERS_PATH expects."""

def _playwright_browser_impl(ctx):
    out = ctx.actions.declare_directory("browsers_%s/%s" % (ctx.label.name, ctx.attr.install_dir))
    ctx.actions.run_shell(
        inputs = [ctx.file.archive],
        outputs = [out],
        # A cache doesn't store empty directories, so a symlink to one (WebKit.framework/Frameworks) would dangle in
        # a tree restored from the cache, and Bazel rejects such a tree. Give empty directories a placeholder file.
        command = "unzip -q {zip} -d {out} && find {out} -type d -empty -exec touch {{}}/.keep \\; && touch {out}/INSTALLATION_COMPLETE {out}/DEPENDENCIES_VALIDATED".format(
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
