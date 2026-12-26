//! The few PDFium functions the reader needs, loaded from the library next to the program.
use std::ffi::{c_char, c_double, c_float, c_int, c_uint, c_ulong, c_void};

pub type Handle = *mut c_void;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Matrix {
    pub a: c_float,
    pub b: c_float,
    pub c: c_float,
    pub d: c_float,
    pub e: c_float,
    pub f: c_float,
}

impl Matrix {
    pub const IDENTITY: Matrix = Matrix { a: 1.0, b: 0.0, c: 0.0, d: 1.0, e: 0.0, f: 0.0 };

}

pub const TEXT: c_int = 1;
pub const IMAGE: c_int = 3;
pub const FORM: c_int = 5;
pub const BGRX: c_int = 3;
pub const WITH_ANNOTATIONS: c_int = 0x01;
pub const FLATTENED: c_int = 1;
pub const NEEDS_PASSWORD: c_ulong = 4;

macro_rules! pdfium {
    ($($field:ident = $name:literal ($($argument:ty),*) $(-> $result:ty)?;)*) => {
        pub struct Pdfium {
            $(pub $field: unsafe extern "C" fn($($argument),*) $(-> $result)?,)*
            _library: libloading::Library,
        }

        impl Pdfium {
            pub fn load() -> Result<Pdfium, Box<dyn std::error::Error>> {
                let path = std::env::current_exe()?.with_file_name(libloading::library_filename("pdfium"));
                // Safety: the signatures below are copied from the headers of the pinned PDFium release.
                unsafe {
                    let library = libloading::Library::new(path)?;
                    let pdfium = Pdfium { $($field: *library.get($name)?,)* _library: library };
                    (pdfium.init)();
                    Ok(pdfium)
                }
            }
        }
    };
}

pdfium! {
    init = b"FPDF_InitLibrary\0" ();
    last_error = b"FPDF_GetLastError\0" () -> c_ulong;
    load_document = b"FPDF_LoadMemDocument64\0" (*const c_void, usize, *const c_char) -> Handle;
    page_count = b"FPDF_GetPageCount\0" (Handle) -> c_int;
    load_page = b"FPDF_LoadPage\0" (Handle, c_int) -> Handle;
    close_page = b"FPDF_ClosePage\0" (Handle);
    flatten = b"FPDFPage_Flatten\0" (Handle, c_int) -> c_int;
    page_width = b"FPDF_GetPageWidthF\0" (Handle) -> c_float;
    page_height = b"FPDF_GetPageHeightF\0" (Handle) -> c_float;
    page_to_device = b"FPDF_PageToDevice\0" (Handle, c_int, c_int, c_int, c_int, c_int, c_double, c_double, *mut c_int, *mut c_int) -> c_int;
    render = b"FPDF_RenderPageBitmap\0" (Handle, Handle, c_int, c_int, c_int, c_int, c_int, c_int);
    bitmap = b"FPDFBitmap_CreateEx\0" (c_int, c_int, c_int, *mut c_void, c_int) -> Handle;
    destroy_bitmap = b"FPDFBitmap_Destroy\0" (Handle);
    count_objects = b"FPDFPage_CountObjects\0" (Handle) -> c_int;
    object = b"FPDFPage_GetObject\0" (Handle, c_int) -> Handle;
    count_form_objects = b"FPDFFormObj_CountObjects\0" (Handle) -> c_int;
    form_object = b"FPDFFormObj_GetObject\0" (Handle, c_ulong) -> Handle;
    object_type = b"FPDFPageObj_GetType\0" (Handle) -> c_int;
    set_active = b"FPDFPageObj_SetIsActive\0" (Handle, c_int) -> c_int;
    load_text = b"FPDFText_LoadPage\0" (Handle) -> Handle;
    close_text = b"FPDFText_ClosePage\0" (Handle);
    count_chars = b"FPDFText_CountChars\0" (Handle) -> c_int;
    unicode = b"FPDFText_GetUnicode\0" (Handle, c_int) -> c_uint;
    is_hyphen = b"FPDFText_IsHyphen\0" (Handle, c_int) -> c_int;
    char_object = b"FPDFText_GetTextObject\0" (Handle, c_int) -> Handle;
    char_box = b"FPDFText_GetCharBox\0" (Handle, c_int, *mut c_double, *mut c_double, *mut c_double, *mut c_double) -> c_int;
    char_matrix = b"FPDFText_GetMatrix\0" (Handle, c_int, *mut Matrix) -> c_int;
    font_size = b"FPDFText_GetFontSize\0" (Handle, c_int) -> c_double;
}
