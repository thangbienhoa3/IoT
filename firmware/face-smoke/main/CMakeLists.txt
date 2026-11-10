get_filename_component(REPO_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../.." ABSOLUTE)
set(SAMPLE_IMAGE "${REPO_ROOT}/.local/face-smoke-session/esp-dl/examples/human_face_recognition/faces/bill1.jpg")
if(NOT EXISTS "${SAMPLE_IMAGE}")
    message(FATAL_ERROR "Thieu anh mau Espressif trong .local; xem firmware/face-smoke/README.md")
endif()
idf_component_register(
    SRCS "app_main.cpp"
    INCLUDE_DIRS "."
    REQUIRES human_face_recognition esp_timer esp_psram esp_system
    EMBED_FILES "${SAMPLE_IMAGE}"
)
