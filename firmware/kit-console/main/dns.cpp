#include "board.hpp"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "lwip/sockets.h"
#include "sdkconfig.h"
#include <atomic>
#include <cstring>
#include <sys/time.h>
// Bounded DNS response: redirect an A/IN question to the local configuration
// AP.
namespace {
std::atomic<bool> dns_running{false};
TaskHandle_t dns_handle = nullptr;
StaticSemaphore_t dns_stopped_storage;
SemaphoreHandle_t dns_stopped = nullptr;
} // namespace

static void dns_task(void *) {
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd >= 0) {
        timeval timeout{};
        timeout.tv_usec = 200000;
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
        sockaddr_in address = {};
        address.sin_family = AF_INET;
        address.sin_port = htons(53);
        address.sin_addr.s_addr = INADDR_ANY;
        if (bind(fd, reinterpret_cast<sockaddr *>(&address), sizeof(address)) == 0) {
            uint8_t buffer[512];
            while (dns_running.load(std::memory_order_acquire)) {
                sockaddr_in peer = {};
                socklen_t size = sizeof(peer);
                int n = recvfrom(fd, buffer, sizeof(buffer) - 16, 0,
                                 reinterpret_cast<sockaddr *>(&peer), &size);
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
                sendto(fd, buffer, n + sizeof(answer), 0, reinterpret_cast<sockaddr *>(&peer),
                       size);
            }
        }
        close(fd);
    }
    dns_running.store(false, std::memory_order_release);
    if (dns_stopped)
        xSemaphoreGive(dns_stopped);
    vTaskDelete(nullptr);
}
void dns_start() {
    if (dns_handle) {
        if (dns_running.load(std::memory_order_acquire))
            return;
        if (dns_stopped)
            xSemaphoreTake(dns_stopped, 0);
        dns_handle = nullptr;
    }
    if (!dns_stopped)
        dns_stopped = xSemaphoreCreateBinaryStatic(&dns_stopped_storage);
    xSemaphoreTake(dns_stopped, 0);
    dns_running.store(true, std::memory_order_release);
    BaseType_t ok =
#ifdef CONFIG_KIT_FACE_AI
        xTaskCreatePinnedToCore(dns_task, "portal_dns", 3072, nullptr, 3, &dns_handle, 0);
#else
        xTaskCreate(dns_task, "portal_dns", 3072, nullptr, 3, &dns_handle);
#endif
    if (ok != pdPASS) {
        dns_handle = nullptr;
        dns_running.store(false, std::memory_order_release);
    }
}
void dns_stop() {
    if (!dns_handle)
        return;
    dns_running.store(false, std::memory_order_release);
    if (dns_stopped)
        xSemaphoreTake(dns_stopped, pdMS_TO_TICKS(1000));
    dns_handle = nullptr;
}
