get_filename_component(REPO_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../.." ABSOLUTE)
set(SAMPLE_IMAGE "${REPO_ROOT}/.local/face-smoke-session/esp-dl/examples/human_face_recognition/faces/bill1.jpg")
if(NOT EXISTS "${SAMPLE_IMAGE}")
    message(FATAL_ERROR "Thieu anh mau Espressif trong .local; xem firmware/face-ai/README.md")
endif()
idf_component_register(
    SRCS "app_main.cpp" "camera_ov3660.cpp" "face_b3_harness.cpp"
         "../../kit-console/core/face_service.cpp"
    INCLUDE_DIRS "." "../../kit-console/core"
    REQUIRES human_face_recognition esp32-camera esp_driver_gpio esp_driver_uart esp_timer esp_psram esp_system
    EMBED_FILES "${SAMPLE_IMAGE}"
)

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
