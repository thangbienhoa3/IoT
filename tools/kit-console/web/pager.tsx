export function Pager({
  page, pageSize, hasMore, setPage, setPageSize,
}: {
  page: number;
  pageSize: number;
  hasMore: boolean;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
}) {
  return (
    <div className="pager">
      <label className="page-size">
        <span>Số dòng<span> mỗi trang</span></span>
        <select
          aria-label="Số dòng mỗi trang"
          value={pageSize}
          onChange={(e) => {
            setPageSize(Number(e.target.value));
            setPage(0);
          }}
        >
          <option value="5">5</option>
          <option value="10">10</option>
        </select>
      </label>
      <button
        type="button"
        className="btn"
        aria-label="Trang trước"
        disabled={page === 0}
        onClick={() => setPage(page - 1)}
      >
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M12 4 6 10l6 6" fill="none" stroke="currentColor" strokeWidth="1.8" />
        </svg>
      </button>
      <span className="sub-text" aria-live="polite">Trang {page + 1}</span>
      <button
        type="button"
        className="btn"
        aria-label="Trang sau"
        disabled={!hasMore}
        onClick={() => setPage(page + 1)}
      >
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
          <path d="m8 4 6 6-6 6" fill="none" stroke="currentColor" strokeWidth="1.8" />
        </svg>
      </button>
    </div>
  );
}
