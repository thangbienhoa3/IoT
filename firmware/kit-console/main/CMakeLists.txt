set(kit_sources "app.cpp" "display.cpp" "dns.cpp" "kit_font_vi.c")
if(CONFIG_KIT_TRANSPORT_MQTT)
    list(APPEND kit_sources "mqtt_transport.cpp" "ota_updater.cpp" "../core/mqtt_protocol.cpp")
endif()
idf_component_register(SRCS ${kit_sources}
    INCLUDE_DIRS "." "../core"
    EMBED_TXTFILES "portal.html"
    REQUIRES esp_wifi esp_event esp_netif nvs_flash esp_http_server esp_http_client esp_timer esp_lcd driver json esp_app_format lwip mqtt mbedtls app_update
    PRIV_REQUIRES lvgl__lvgl espressif__esp_websocket_client)
