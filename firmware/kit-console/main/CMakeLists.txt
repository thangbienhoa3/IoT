set(kit_sources "app.cpp" "display.cpp" "dns.cpp" "kit_font_vi.c")
if(CONFIG_KIT_TRANSPORT_MQTT)
    list(APPEND kit_sources "mqtt_transport.cpp" "ota_updater.cpp" "door_output.cpp" "speaker.cpp" "../core/mqtt_protocol.cpp")
    set(kit_sounds "sounds/success.ulaw" "sounds/fail.ulaw")
endif()
set(kit_includes "." "../core")
if(CONFIG_KIT_FACE_AI)
    set(face_b2 "../../face-ai/main")
    set(face_core "../core/face_service.cpp" "../core/face_pose.cpp" "../core/face_store.cpp" "../core/face_cipher.cpp" "../core/face_mac.cpp"
                  "../core/face_event_outbox.cpp" "../core/face_labels.cpp"
                  "face_storage_esp32.cpp" "face_sec_nvs.cpp")
    set_source_files_properties(${face_core} "../core/mqtt_protocol.cpp" PROPERTIES COMPILE_OPTIONS "-std=c++17;-fno-exceptions")
    list(APPEND kit_sources "face_camera.cpp" "face_worker.cpp" "memory_monitor.cpp" "${face_b2}/camera_ov3660.cpp"
         ${face_core})
    list(APPEND kit_includes "${face_b2}")
endif()
idf_component_register(SRCS ${kit_sources}
    INCLUDE_DIRS ${kit_includes}
    EMBED_TXTFILES "portal.html"
    EMBED_FILES ${kit_sounds}
    REQUIRES esp_wifi esp_event esp_netif nvs_flash esp_http_server esp_http_client esp_timer esp_lcd driver json esp_app_format lwip mqtt mbedtls app_update esp_rom
    PRIV_REQUIRES efuse esp_hw_support lvgl__lvgl espressif__esp_websocket_client)

if(CONFIG_KIT_FACE_AI)
    target_link_libraries(${COMPONENT_LIB} PRIVATE
        idf::espressif__esp32-camera idf::human_face_detect idf::human_face_recognition)
    idf_component_get_property(esp_dl_dir esp-dl COMPONENT_DIR)
    include("${esp_dl_dir}/cmake/compile_register.cmake")
    esp_dl_compile_add_yml("${CMAKE_CURRENT_LIST_DIR}/${face_b2}/face_models.compile_req.yml")
endif()
