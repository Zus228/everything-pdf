#include <CoreFoundation/CoreFoundation.h>
#include <mach-o/dyld.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>

static int fail(const char *message) {
    fprintf(stderr, "Everything PDF: %s\n", message);
    CFStringRef detail = CFStringCreateWithCString(NULL, message, kCFStringEncodingUTF8);
    CFOptionFlags response;
    CFUserNotificationDisplayAlert(0, kCFUserNotificationStopAlertLevel, NULL, NULL, NULL,
        CFSTR("Everything PDF"), detail, CFSTR("OK"), NULL, NULL, &response);
    if (detail) CFRelease(detail);
    return 1;
}

int main(int argc, char **argv) {
    if (argc == 3 && strcmp(argv[1], "--show-error") == 0) return fail(argv[2]);
    char executable[PATH_MAX], resolved[PATH_MAX], node[PATH_MAX], script[PATH_MAX];
    uint32_t size = sizeof(executable);
    if (_NSGetExecutablePath(executable, &size) != 0 || !realpath(executable, resolved))
        return fail("Не удалось определить папку приложения. Распакуйте архив заново.");
    char *slash = strrchr(resolved, '/');
    if (!slash) return fail("Повреждён путь приложения.");
    *slash = '\0';
#if defined(__arm64__)
    const char *arch = "arm64";
#elif defined(__x86_64__)
    const char *arch = "x64";
#else
#error Unsupported architecture
#endif
    int node_len = snprintf(node, sizeof(node), "%s/../Resources/runtime/darwin-%s/bin/node", resolved, arch);
    int script_len = snprintf(script, sizeof(script), "%s/../Resources/launch.mjs", resolved);
    if (node_len < 0 || script_len < 0 || node_len >= (int)sizeof(node) || script_len >= (int)sizeof(script))
        return fail("Слишком длинный путь приложения. Переместите его в папку Программы.");
    if (access(node, X_OK) != 0 || access(script, R_OK) != 0)
        return fail("В архиве не хватает файлов приложения. Скачайте и распакуйте полный архив Everything PDF.");
    unsetenv("NODE_OPTIONS");
    unsetenv("NODE_PATH");
    unsetenv("NODE_REPL_EXTERNAL_MODULE");
    unsetenv("NODE_COMPILE_CACHE");
    char **args = calloc((size_t)argc + 2, sizeof(char *));
    if (!args) return fail("Не хватает памяти для запуска приложения.");
    args[0] = node;
    args[1] = script;
    for (int i = 1; i < argc; ++i) args[i + 1] = argv[i];
    execv(node, args);
    free(args);
    return fail("Не удалось запустить встроенный движок. Для этой версии требуется macOS 13.5 или новее.");
}
