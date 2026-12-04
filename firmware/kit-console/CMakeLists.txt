cmake_minimum_required(VERSION 3.16)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
# Các thư mục component phải được chọn trước khi ESP-IDF xử lý Kconfig.
if(NOT SDKCONFIG)
    set(SDKCONFIG "${CMAKE_CURRENT_LIST_DIR}/sdkconfig")
endif()
foreach(config IN ITEMS ${SDKCONFIG_DEFAULTS} "${SDKCONFIG}")
    if(EXISTS "${config}")
        file(STRINGS "${config}" face_setting REGEX "^(CONFIG_KIT_FACE_AI=|# CONFIG_KIT_FACE_AI is not set)")
        if(face_setting)
            set(kit_face_setting "${face_setting}")
        endif()
    endif()
endforeach()
if(kit_face_setting STREQUAL "CONFIG_KIT_FACE_AI=y")
    set(face_project "${CMAKE_CURRENT_LIST_DIR}/../face-ai")
    set(esp_dl "${CMAKE_CURRENT_LIST_DIR}/../../.local/face-smoke-session/esp-dl")
    foreach(component IN ITEMS
            "${esp_dl}/esp-dl"
            "${esp_dl}/models/human_face_detect"
            "${esp_dl}/models/human_face_recognition"
            "${face_project}/managed_components/espressif__esp32-camera"
            "${face_project}/managed_components/espressif__esp_jpeg"
            "${face_project}/managed_components/espressif__esp_new_jpeg"
            "${face_project}/managed_components/espressif__dl_fft")
        if(NOT EXISTS "${component}/CMakeLists.txt")
            message(FATAL_ERROR "Thiếu component ${component}. Xem firmware/kit-console/README.md.")
        endif()
        list(APPEND EXTRA_COMPONENT_DIRS "${component}")
    endforeach()
    idf_build_set_property(DEPENDENCIES_LOCK "${CMAKE_BINARY_DIR}/dependencies.lock")
endif()
set(KIT_APP_VERSION "0.1.0" CACHE STRING "Kit Console release version")
set(PROJECT_VER "${KIT_APP_VERSION}")
project(kit_console VERSION 0.1.0)
