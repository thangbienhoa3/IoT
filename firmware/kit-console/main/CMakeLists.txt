idf_component_register(SRCS "app.cpp" "display.cpp" "dns.cpp" "kit_font_vi.c"
    INCLUDE_DIRS "." "../core"
    EMBED_TXTFILES "portal.html"
    REQUIRES esp_wifi esp_event esp_netif nvs_flash esp_http_server esp_http_client esp_timer esp_lcd driver json esp_app_format lwip)
