#include "board.hpp"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "lwip/sockets.h"
#include "sdkconfig.h"
#include <cstring>
// Bounded DNS response: redirect an A/IN question to the local configuration
// AP.
static void dns_task(void *) {
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) {
        vTaskDelete(nullptr);
        return;
    }
    sockaddr_in address = {};
    address.sin_family = AF_INET;
    address.sin_port = htons(53);
    address.sin_addr.s_addr = INADDR_ANY;
    if (bind(fd, reinterpret_cast<sockaddr *>(&address), sizeof(address)) < 0) {
        close(fd);
        vTaskDelete(nullptr);
        return;
    }
    uint8_t buffer[512];
    while (true) {
        sockaddr_in peer = {};
        socklen_t size = sizeof(peer);
        int n = recvfrom(fd, buffer, sizeof(buffer) - 16, 0, reinterpret_cast<sockaddr *>(&peer),
                         &size);
        if (n < 17 || (buffer[2] & 0x80) || buffer[4] != 0 || buffer[5] != 1)
            continue;
        int p = 12;
        while (p < n && buffer[p] != 0) {
            int len = buffer[p];
            if (len > 63 || p + len + 1 >= n) {
                p = n;
                break;
            }
            p += len + 1;
        }
        if (p + 5 > n || buffer[p + 1] != 0 || buffer[p + 2] != 1 || buffer[p + 3] != 0 ||
            buffer[p + 4] != 1)
            continue;
        n = p + 5;
        buffer[2] = 0x81;
        buffer[3] = 0x80;
        buffer[6] = 0;
        buffer[7] = 1;
        buffer[8] = buffer[9] = buffer[10] = buffer[11] = 0;
        const uint8_t answer[] = {0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 0, 0, 4, 192, 168, 4, 1};
        memcpy(buffer + n, answer, sizeof(answer));
        sendto(fd, buffer, n + sizeof(answer), 0, reinterpret_cast<sockaddr *>(&peer), size);
    }
}
void dns_start() {
#ifdef CONFIG_KIT_FACE_AI
    xTaskCreatePinnedToCore(dns_task, "portal_dns", 3072, nullptr, 3, nullptr, 0);
#else
    xTaskCreate(dns_task, "portal_dns", 3072, nullptr, 3, nullptr);
#endif
}
