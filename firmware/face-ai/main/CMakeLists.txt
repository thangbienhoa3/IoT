get_filename_component(REPO_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../.." ABSOLUTE)
set(SAMPLE_IMAGE "${REPO_ROOT}/.local/face-smoke-session/esp-dl/examples/human_face_recognition/faces/bill1.jpg")
if(NOT EXISTS "${SAMPLE_IMAGE}")
    message(FATAL_ERROR "Thieu anh mau Espressif trong .local; xem firmware/face-ai/README.md")
endif()
set(FACE_B4_SOURCES)
if(CONFIG_FACE_SMOKE_B4)
    set(FACE_B4_SOURCES
        "face_b4_harness.cpp" "esp32_face_storage.cpp" "../../kit-console/main/face_storage_esp32.cpp"
        "../../kit-console/core/face_store.cpp" "../../kit-console/core/face_cipher.cpp" "../../kit-console/core/face_mac.cpp")
    set_source_files_properties(${FACE_B4_SOURCES} PROPERTIES
        COMPILE_OPTIONS "-Wall;-Wextra;-Werror;-fno-exceptions")
    set_property(SOURCE "esp32_face_storage.cpp" "../../kit-console/main/face_storage_esp32.cpp"
                 "../../kit-console/core/face_store.cpp" "../../kit-console/core/face_cipher.cpp" "../../kit-console/core/face_mac.cpp"
                 APPEND PROPERTY COMPILE_OPTIONS "-std=c++17")
endif()
idf_component_register(
    SRCS "app_main.cpp" "camera_ov3660.cpp" "face_b3_harness.cpp"
         "../../kit-console/core/face_service.cpp" ${FACE_B4_SOURCES}
    INCLUDE_DIRS "." "../../kit-console/core" "../../kit-console/main"
    REQUIRES human_face_recognition esp32-camera esp_driver_gpio esp_driver_uart esp_timer esp_psram
             esp_system esp_partition mbedtls esp_rom
    EMBED_FILES "${SAMPLE_IMAGE}"
)

if(CONFIG_FACE_SMOKE_B4)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE KIT_FACE_LEGACY_HARNESS)
endif()

idf_build_get_property(_build_components BUILD_COMPONENTS)
if("espressif__esp-dl" IN_LIST _build_components)
    idf_component_get_property(_espdl_dir espressif__esp-dl COMPONENT_DIR)
elseif("esp-dl" IN_LIST _build_components)
    idf_component_get_property(_espdl_dir esp-dl COMPONENT_DIR)
endif()
if(_espdl_dir)
    include("${_espdl_dir}/cmake/compile_register.cmake")
    esp_dl_compile_add_yml("${CMAKE_CURRENT_LIST_DIR}/face_models.compile_req.yml")
endif()
