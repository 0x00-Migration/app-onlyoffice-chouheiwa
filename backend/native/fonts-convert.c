/* ONLYOFFICE 10.0.0.169 x2t accepts params.xml followed by an optional XML
 * overlay (core/X2tConverter/src/main.cpp). DocService supplies passwords in
 * that overlay. Preserve them, append our private font table, then replace
 * this process: no persistent runtime, task-file writes or signal proxy. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int fail(const char *message) {
    fprintf(stderr, "fonts-convert: %s\n", message);
    return 1;
}

int main(int argc, char **argv) {
    const char *fonts = getenv("OO_ALLFONTS"), *x2t = getenv("OO_X2T");
    const char *open = "<TaskQueueDataConvert>", *close = "</TaskQueueDataConvert>";
    if (argc < 2 || argc > 3 || !fonts || fonts[0] != '/' || !x2t || x2t[0] != '/')
        return fail("invalid converter configuration or arguments");
    const char *xml = argc == 3 ? argv[2] : open;
    size_t prefix = strlen(xml);
    if (argc == 3) {
        const char *end = strstr(xml, close);
        if (strncmp(xml, open, strlen(open)) || !end || end[strlen(close)])
            return fail("invalid supplemental task XML");
        prefix = (size_t)(end - xml);
    }
    /* Linux argv/env limits bound these lengths; allocate for worst-case escaping. */
    size_t capacity = prefix + strlen(fonts) * 6 + 128;
    char *overlay = malloc(capacity);
    if (!overlay) return fail("allocation failed");
    memcpy(overlay, xml, prefix);
    char *out = overlay + prefix;
    const char *tag = "<m_sAllFontsPath>";
    memcpy(out, tag, strlen(tag)); out += strlen(tag);
    for (const unsigned char *p = (const unsigned char *)fonts; *p; ++p) {
        const char *escaped = NULL;
        switch (*p) {
            case '&': escaped = "&amp;"; break;
            case '<': escaped = "&lt;"; break;
            case '>': escaped = "&gt;"; break;
            case '"': escaped = "&quot;"; break;
            case '\'': escaped = "&apos;"; break;
            case '\t': escaped = "&#9;"; break;
            case '\n': escaped = "&#10;"; break;
            case '\r': escaped = "&#13;"; break;
            default:
                if (*p < 32) { free(overlay); return fail("invalid font path"); }
        }
        if (escaped) { memcpy(out, escaped, strlen(escaped)); out += strlen(escaped); }
        else *out++ = (char)*p;
    }
    strcpy(out, "</m_sAllFontsPath></TaskQueueDataConvert>");
    char *args[] = {(char *)x2t, argv[1], overlay, NULL};
    execv(x2t, args);
    /* Never print the overlay: it can contain document passwords. */
    free(overlay);
    return fail("cannot execute x2t");
}
